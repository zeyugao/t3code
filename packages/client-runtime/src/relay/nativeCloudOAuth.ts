// @effect-diagnostics globalFetch:off globalTimers:off globalDate:off - The account store runs across Electron, React Native and Nitro outside their Effect runtimes.
import type { CloudAccountSource } from "./cloudAccountService.ts";
import {
  buildConnectAuthorizeRequestUrl,
  connectAuthorizeRedirectUri,
  CONNECT_OAUTH_SCOPES,
  readConnectAuthorizationCallback,
  type ConnectAuthorizeTarget,
} from "@t3tools/shared/connectAuth";
import { clerkFrontendApiUrlFromPublishableKey } from "@t3tools/shared/relayAuth";
import * as Schema from "effect/Schema";

const DeviceResponse = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri: Schema.String,
  verification_uri_complete: Schema.optional(Schema.String),
  expires_in: Schema.Number,
  interval: Schema.optional(Schema.Number),
});

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.String),
  expires_in: Schema.Number,
});

const Account = Schema.Struct({
  sub: Schema.String,
  email: Schema.optional(Schema.String),
});

const Credential = Schema.Struct({
  issuer: Schema.String,
  clientId: Schema.String,
  account: Account,
  accessToken: Schema.String,
  refreshToken: Schema.String,
  expiresAt: Schema.Number,
});

type Credential = typeof Credential.Type;
export type NativeCloudAccount = typeof Account.Type;
export interface NativeCloudOAuthPrompt {
  readonly code: string;
  readonly url: string;
  readonly verificationUrl: string;
}

type ShowOAuthPrompt = (prompt: NativeCloudOAuthPrompt, finishWhenPending: () => void) => void;

export interface NativeCloudCodeFlow {
  readonly hostedAppUrl: string;
  readonly target: ConnectAuthorizeTarget;
  readonly makePkce: () => Promise<{
    readonly state: string;
    readonly challenge: string;
    readonly verifier: string;
  }>;
  readonly authorize: (input: {
    readonly url: string;
    readonly redirectUri: string;
    readonly state: string;
    readonly signal: AbortSignal;
    readonly waiting: () => void;
  }) => Promise<
    | { readonly type: "callback"; readonly url: string }
    | { readonly type: "cancelled" }
    | { readonly type: "unavailable" }
  >;
}

export interface NativeCloudOAuthState {
  readonly loaded: boolean;
  readonly restoreFailed: boolean;
  readonly account: NativeCloudAccount | null;
  readonly prompt: NativeCloudOAuthPrompt | null;
  readonly browserUrl: string | null;
  readonly phase: "idle" | "starting" | "waiting" | "verifying" | "error";
}

export const emptyNativeCloudOAuthState: NativeCloudOAuthState = {
  loaded: false,
  restoreFailed: false,
  account: null,
  prompt: null,
  browserUrl: null,
  phase: "idle",
};

export function isNativeCloudSignInActive(phase: NativeCloudOAuthState["phase"]): boolean {
  return phase === "starting" || phase === "waiting" || phase === "verifying";
}

const decodeCredential = Schema.decodeUnknownSync(Schema.fromJsonString(Credential));
const decodeDevice = Schema.decodeUnknownSync(DeviceResponse);
const decodeToken = Schema.decodeUnknownSync(TokenResponse);
const decodeAccount = Schema.decodeUnknownSync(Account);

class OAuthRequestError extends Schema.TaggedError<OAuthRequestError>()("OAuthRequestError", {
  status: Schema.Number,
  code: Schema.optionalKey(Schema.String),
}) {}

const isOAuthRequestError = Schema.is(OAuthRequestError);

export function resolveNativeCloudOAuthConfig(
  publishableKey: string | null,
  clientId: string | null,
) {
  if (!publishableKey || !clientId) return null;
  try {
    return { issuer: clerkFrontendApiUrlFromPublishableKey(publishableKey), clientId };
  } catch {
    return null;
  }
}

function wait(delay: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error("Authorization cancelled."));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, delay);
    const abort = () => {
      clearTimeout(timer);
      reject(new Error("Authorization cancelled."));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function createNativeCloudOAuth(options: {
  readonly issuer: string;
  readonly clientId: string;
  readonly fetch?: typeof globalThis.fetch;
  readonly codeFlow?: NativeCloudCodeFlow;
  readonly read: () => Promise<string | null>;
  readonly write: (value: string | null) => Promise<void>;
}) {
  const { issuer, clientId } = options;
  let state = emptyNativeCloudOAuthState;
  let credential: Credential | null = null;
  let restored: Promise<void> | undefined;
  let authorizing: { controller: AbortController; task: Promise<void> } | undefined;
  let unsaved = false;
  let signingOut: Promise<void> | undefined;
  let refreshing: Promise<string | null> | undefined;
  const listeners = new Set<() => void>();

  function publish(patch: Partial<NativeCloudOAuthState>) {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  }

  async function request(
    path: string,
    init: RequestInit,
    signal?: AbortSignal,
    timeoutMs = 10_000,
  ) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) throw new Error("Authorization cancelled.");
    signal?.addEventListener("abort", abort, { once: true });
    const timeout = setTimeout(abort, timeoutMs);
    try {
      const response = await (options.fetch ?? globalThis.fetch)(new URL(path, issuer).href, {
        ...init,
        signal: controller.signal,
        redirect: "error",
        credentials: "omit",
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        const code = typeof body?.error === "string" ? body.error : undefined;
        throw new OAuthRequestError({
          status: response.status,
          ...(code === undefined ? {} : { code }),
        });
      }
      return init.method === "HEAD" || response.status === 204 ? null : await response.json();
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", abort);
    }
  }

  function post(path: string, fields: Record<string, string>, signal?: AbortSignal) {
    return request(
      path,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ ...fields, client_id: clientId }).toString(),
      },
      signal,
    );
  }

  function restore() {
    restored ??= options
      .read()
      .then((stored) => {
        if (credential) return;
        let saved = null;
        if (stored !== null) {
          try {
            saved = decodeCredential(stored);
          } catch {
            throw new Error("Could not read the saved T3 Connect credential.");
          }
        }
        credential = saved?.issuer === issuer && saved.clientId === clientId ? saved : null;
        publish({ loaded: true, restoreFailed: false, account: credential?.account ?? null });
      })
      .catch(() => {
        if (credential) return;
        restored = undefined;
        publish({ restoreFailed: true });
        throw new Error("Could not read the saved T3 Connect credential.");
      });
    return restored;
  }

  function makeCredential(
    account: NativeCloudAccount,
    token: typeof TokenResponse.Type,
    fallbackRefreshToken?: string,
  ): Credential {
    const refreshToken = token.refresh_token ?? fallbackRefreshToken;
    if (
      !refreshToken ||
      !token.access_token ||
      !Number.isFinite(token.expires_in) ||
      token.expires_in <= 0
    ) {
      throw new Error("Clerk did not issue a refreshable T3 Connect credential.");
    }
    return {
      issuer,
      clientId,
      account,
      accessToken: token.access_token,
      refreshToken,
      expiresAt: Date.now() + token.expires_in * 1000,
    };
  }

  function revoke(refreshToken: string) {
    return post("/oauth/token/revoke", {
      token: refreshToken,
      token_type_hint: "refresh_token",
    }).catch(() => undefined);
  }

  async function readToken(): Promise<string | null> {
    await restore();
    if (signingOut || !credential) return null;
    if (!unsaved && credential.expiresAt > Date.now() + 60_000) return credential.accessToken;
    const previous = credential;
    refreshing ??= (async () => {
      try {
        if (!unsaved || previous.expiresAt <= Date.now()) {
          const token = decodeToken(
            await post("/oauth/token", {
              grant_type: "refresh_token",
              refresh_token: previous.refreshToken,
            }),
          );
          credential = makeCredential(previous.account, token, previous.refreshToken);
          unsaved = true;
        }
        // Keep the rotated token in memory even if the secure store is temporarily unavailable.
        try {
          await options.write(JSON.stringify(credential));
          unsaved = false;
        } catch {
          // The current process can keep using the rotated grant while storage recovers.
        }
        return credential?.accessToken ?? null;
      } catch (error) {
        if (isOAuthRequestError(error) && error.code === "invalid_grant") {
          credential = null;
          unsaved = false;
          publish({ account: null });
          await options.write(null).catch(() => undefined);
          return null;
        }
        // oxlint-disable-next-line eslint/preserve-caught-error -- Decode errors can contain OAuth tokens.
        throw new Error("Could not refresh T3 Connect authorization.");
      }
    })().finally(() => {
      refreshing = undefined;
    });
    const accessToken = await refreshing;
    return signingOut ? null : accessToken;
  }

  function verificationUrl(value: string) {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password)
      throw new Error("Invalid Clerk verification URL.");
    return url.href;
  }

  async function authorizeWithDeviceCode(signal: AbortSignal, onPrompt?: ShowOAuthPrompt) {
    const device = decodeDevice(
      await post(
        "/oauth/device_authorization",
        {
          scope: CONNECT_OAUTH_SCOPES.join(" "),
        },
        signal,
      ),
    );
    if (signal.aborted) return;
    const manualUrl = verificationUrl(device.verification_uri);
    const prompt = {
      url: device.verification_uri_complete
        ? verificationUrl(device.verification_uri_complete)
        : manualUrl,
      verificationUrl: manualUrl,
      code: device.user_code,
    };
    publish({ phase: "waiting", prompt, browserUrl: prompt.url });
    let finishWhenPending = false;
    onPrompt?.(prompt, () => {
      if (finishWhenPending || signal.aborted || state.prompt !== prompt || credential) return;
      finishWhenPending = true;
      publish({ phase: "verifying" });
    });
    const deadline = Date.now() + device.expires_in * 1000;
    let interval = Math.max(1, device.interval ?? 5) * 1000;
    while (Date.now() + interval < deadline) {
      await wait(interval, signal);
      if (Date.now() >= deadline) break;
      const finalPoll = finishWhenPending;
      let response;
      try {
        response = await post(
          "/oauth/token",
          {
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
            device_code: device.device_code,
          },
          signal,
        );
      } catch (error) {
        if (signal.aborted) return;
        if (isOAuthRequestError(error)) {
          if (error.code === "access_denied" || (finalPoll && error.code === "expired_token"))
            return;
          if (error.code === "authorization_pending") {
            if (finalPoll) return;
            continue;
          }
        }
        if (!isOAuthRequestError(error) || error.status >= 500 || error.code === "slow_down") {
          interval += 5000;
          continue;
        }
        throw error;
      }
      publish({ phase: "verifying" });
      return decodeToken(response);
    }
    if (!finishWhenPending) throw new Error("T3 Connect authorization timed out.");
  }

  async function authorizeWithCode(flow: NativeCloudCodeFlow, signal: AbortSignal) {
    const connectPage = new URL("/connect", flow.hostedAppUrl);
    try {
      await request(connectPage.href, { method: "HEAD" }, signal, 3_000);
    } catch {
      return "unavailable" as const;
    }
    const { state: expectedState, challenge, verifier } = await flow.makePkce();
    if (signal.aborted) return;
    const redirectUri = connectAuthorizeRedirectUri(flow.target);
    const url = buildConnectAuthorizeRequestUrl({
      ...flow.target,
      hostedAppUrl: flow.hostedAppUrl,
      state: expectedState,
      challenge,
    });
    const result = await flow.authorize({
      url,
      redirectUri,
      state: expectedState,
      signal,
      waiting: () => {
        if (!signal.aborted) publish({ phase: "waiting", browserUrl: url });
      },
    });
    if (signal.aborted || result.type === "cancelled") return;
    if (result.type === "unavailable") return "unavailable" as const;
    const callback = readConnectAuthorizationCallback(result.url, redirectUri, expectedState);
    if (callback?.type === "error" && callback.error === "access_denied") return;
    if (callback?.type !== "code") throw new Error("Invalid T3 Connect authorization callback.");
    publish({ phase: "verifying", browserUrl: null });
    return decodeToken(
      await post(
        "/oauth/token",
        {
          grant_type: "authorization_code",
          code: callback.code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
        },
        signal,
      ),
    );
  }

  async function saveAuthorizedToken(token: typeof TokenResponse.Type, signal: AbortSignal) {
    try {
      const account = decodeAccount(
        await request(
          "/oauth/userinfo",
          {
            headers: { Authorization: `Bearer ${token.access_token}` },
          },
          signal,
        ),
      );
      if (signal.aborted) return;
      const next = makeCredential(account, token);
      await options.write(JSON.stringify(next));
      if (signal.aborted) {
        await options.write(null);
        return;
      }
      credential = next;
      restored = Promise.resolve();
      publish({ loaded: true, restoreFailed: false, account });
    } finally {
      if (!credential && token.refresh_token) void revoke(token.refresh_token);
    }
  }

  async function authorize(
    signal: AbortSignal,
    onPrompt: ShowOAuthPrompt | undefined,
    deviceOnly: boolean,
  ) {
    try {
      // Starting a fresh grant lets the user replace an unreadable credential.
      await restore().catch(() => undefined);
      if (!credential) await refreshing?.catch(() => undefined);
      if (credential || signal.aborted) return;
      const codeResult =
        options.codeFlow && !deviceOnly
          ? await authorizeWithCode(options.codeFlow, signal)
          : "unavailable";
      const token =
        codeResult === "unavailable" && !signal.aborted
          ? await authorizeWithDeviceCode(signal, onPrompt)
          : codeResult;
      if (token && token !== "unavailable") await saveAuthorizedToken(token, signal);
    } catch {
      if (!signal.aborted) {
        publish({ phase: "error" });
        throw new Error("Could not authorize T3 Connect.");
      }
    } finally {
      authorizing = undefined;
      publish({
        phase: state.phase === "error" ? "error" : "idle",
        prompt: null,
        browserUrl: null,
      });
    }
  }

  function signIn(onPrompt?: ShowOAuthPrompt, deviceOnly = false): Promise<void> {
    if (credential || signingOut) return Promise.resolve();
    if (authorizing) return authorizing.task;
    const controller = new AbortController();
    const task = Promise.resolve().then(() => authorize(controller.signal, onPrompt, deviceOnly));
    authorizing = { controller, task };
    publish({ phase: "starting" });
    return task;
  }

  function signOut() {
    const authorization = authorizing;
    authorization?.controller.abort();
    signingOut ??= (async () => {
      await restore();
      await authorization?.task.catch(() => undefined);
      await refreshing?.catch(() => undefined);
      const previous = credential;
      await options.write(null);
      credential = null;
      unsaved = false;
      publish({ account: null });
      if (previous) await revoke(previous.refreshToken);
    })().finally(() => {
      signingOut = undefined;
    });
    return signingOut;
  }

  return {
    getSnapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    restore,
    refreshAccount: () => {
      if (!state.loaded) return restore();
      publish({});
      return Promise.resolve();
    },
    readToken,
    signIn,
    async signInWithCode(onPrompt?: ShowOAuthPrompt) {
      const previous = authorizing;
      previous?.controller.abort();
      await previous?.task.catch(() => undefined);
      return signIn(onPrompt, true);
    },
    cancelSignIn: () => {
      if (!credential) authorizing?.controller.abort();
    },
    signOut,
  };
}

export function nativeCloudAccountSource(
  account: Pick<
    ReturnType<typeof createNativeCloudOAuth>,
    "getSnapshot" | "subscribe" | "readToken"
  >,
): CloudAccountSource & { readonly readToken: () => Promise<string | null> } {
  return {
    readToken: account.readToken,
    addListener(listener) {
      const emit = () => {
        const { loaded, account: user } = account.getSnapshot();
        listener({
          client: { id: "native-cloud-oauth" },
          user: loaded ? user && { id: user.sub } : undefined,
        });
      };
      const unsubscribe = account.subscribe(emit);
      emit();
      return unsubscribe;
    },
  };
}
