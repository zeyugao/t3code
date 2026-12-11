import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import { readHashParams } from "./remote.ts";

const CONNECT_AUTH_STATE_PARAM = "state";
const CONNECT_AUTH_CHALLENGE_PARAM = "challenge";
const CONNECT_AUTH_PORT_PARAM = "port";
const CONNECT_AUTH_MOBILE_PARAM = "mobile";
const CONNECT_LOOPBACK_CALLBACK_PATH = "/callback";

const CONNECT_AUTHORIZE_PATH = "/connect";

export const DEFAULT_HOSTED_APP_URL = "https://app.t3.codes";
export const CONNECT_LOOPBACK_PORT = 34338;

export const CONNECT_OAUTH_SCOPES = ["openid", "profile", "email", "offline_access"] as const;

const CONNECT_MOBILE_SCHEMES = [
  "t3code",
  "t3code-dev",
  "t3code-preview",
  "t3nitro",
  "t3nitro-dev",
] as const;
export type ConnectMobileScheme = (typeof CONNECT_MOBILE_SCHEMES)[number];

export function isConnectMobileScheme(value: unknown): value is ConnectMobileScheme {
  return CONNECT_MOBILE_SCHEMES.some((scheme) => scheme === value);
}

export type ConnectAuthorizeTarget =
  | { readonly loopbackPort: number }
  | { readonly mobileScheme: ConnectMobileScheme };

export type ConnectAuthorizeRequest = ConnectAuthorizeTarget & {
  readonly state: string;
  readonly challenge: string;
};

export const makeConnectPkceRequest = Effect.fn("connect.auth.makePkceRequest")(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const verifier = Base64Url.encode(yield* random.randomBytes(32));
  const challenge = Base64Url.encode(
    yield* digest.digest(Digest.sha256, new TextEncoder().encode(verifier)),
  );
  const state = Base64Url.encode(yield* random.randomBytes(16));
  return { verifier, challenge, state };
});

/** Route through /connect because Clerk's signed-out redirect can lose OAuth query parameters. */
export function buildConnectAuthorizeRequestUrl(
  input: ConnectAuthorizeRequest & { readonly hostedAppUrl: string },
): string {
  const url = new URL(CONNECT_AUTHORIZE_PATH, input.hostedAppUrl);
  url.hash = new URLSearchParams([
    [CONNECT_AUTH_STATE_PARAM, input.state],
    [CONNECT_AUTH_CHALLENGE_PARAM, input.challenge],
    "mobileScheme" in input
      ? [CONNECT_AUTH_MOBILE_PARAM, input.mobileScheme]
      : [CONNECT_AUTH_PORT_PARAM, String(input.loopbackPort)],
  ]).toString();
  return url.toString();
}

export function readConnectAuthorizeRequest(url: URL): ConnectAuthorizeRequest | null {
  const params = readHashParams(url);
  const state = params.get(CONNECT_AUTH_STATE_PARAM)?.trim() ?? "";
  const challenge = params.get(CONNECT_AUTH_CHALLENGE_PARAM)?.trim() ?? "";
  if (!state || !challenge) return null;
  const mobileScheme = params.get(CONNECT_AUTH_MOBILE_PARAM);
  if (mobileScheme !== null) {
    return !params.has(CONNECT_AUTH_PORT_PARAM) && isConnectMobileScheme(mobileScheme)
      ? { state, challenge, mobileScheme }
      : null;
  }
  const loopbackPort = parseLoopbackPort(params.get(CONNECT_AUTH_PORT_PARAM)?.trim() ?? "");
  return loopbackPort === null ? null : { state, challenge, loopbackPort };
}

function parseLoopbackPort(value: string): number | null {
  if (!/^\d{1,5}$/.test(value)) {
    return null;
  }
  const port = Number(value);
  return port >= 1 && port <= 65535 ? port : null;
}

/** Must match the loopback redirect URI registered on the Clerk CLI OAuth app. */
export function connectLoopbackRedirectUri(port: number): string {
  return `http://127.0.0.1:${port}${CONNECT_LOOPBACK_CALLBACK_PATH}`;
}

export function connectAuthorizeRedirectUri(target: ConnectAuthorizeTarget): string {
  return "mobileScheme" in target
    ? `${target.mobileScheme}://oauth/callback`
    : connectLoopbackRedirectUri(target.loopbackPort);
}

export function readConnectAuthorizationCallback(
  callbackUrl: string,
  redirectUri: string,
  state: string,
) {
  try {
    const url = new URL(callbackUrl);
    const expected = new URL(redirectUri);
    if (
      url.protocol !== expected.protocol ||
      url.host !== expected.host ||
      url.pathname !== expected.pathname ||
      url.username ||
      url.password ||
      url.hash ||
      url.searchParams.getAll("state").length !== 1 ||
      url.searchParams.get("state") !== state
    )
      return null;
    const code = url.searchParams.get("code");
    if (code && url.searchParams.getAll("code").length === 1 && !url.searchParams.has("error")) {
      return { type: "code", code } as const;
    }
    if (!url.searchParams.has("code") && url.searchParams.get("error")) {
      return { type: "error", error: url.searchParams.get("error")! } as const;
    }
  } catch {
    return null;
  }
  return null;
}

export function buildConnectClerkAuthorizeUrl(input: {
  readonly authorizationEndpoint: string;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly scopes: ReadonlyArray<string>;
  readonly state: string;
  readonly challenge: string;
}): string {
  const url = new URL(input.authorizationEndpoint);
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", input.scopes.join(" "));
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}
