import {
  hasRelayRoute,
  RelayConnectionRegistration,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import {
  createCloudAccountService,
  createManagedRelayQueryManager,
  createNativeCloudOAuth,
  nativeCloudAccountSource,
  resolveNativeCloudOAuthConfig,
  deregisterManagedRelayEnvironment,
  ManagedRelay,
  managedRelaySessionAtom,
  readManagedRelaySnapshotState,
  setManagedRelaySession,
} from "@t3tools/client-runtime/relay";
import { createRelayEnvironmentDiscoveryAtoms } from "@t3tools/client-runtime/state/relay";
import {
  createRuntimeCommand,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { RelayHostRequest } from "@t3tools/contracts/relay";
import { makeConnectPkceRequest } from "@t3tools/shared/connectAuth";
import { useAtomValue } from "@effect/atom-react";
import { T3Clerk } from "app-t3clerk";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { ViewController } from "nitro-ui-renderer";

import {
  setPushRegistrationSession,
  unregisterPushDevice,
} from "../features/notifications/pushRegistration.ts";
import {
  CLERK_CLI_OAUTH_CLIENT_ID,
  CLERK_PUBLISHABLE_KEY,
  CLERK_RELAY_JWT_TEMPLATE,
  HOSTED_APP_URL,
} from "../cloud/config.ts";
import { authorizeInBrowser } from "../cloud/browserAuthorization.ts";
import { connectionAtomRuntime, relayAtomRuntime } from "../connection/runtime.ts";
import { onAppStateChange } from "../platform/deviceSignals.ts";
import { platformFetch } from "../platform/globals.ts";
import { layer as platformCrypto } from "../platform/crypto.ts";
import { t3Platform } from "../platform/native.ts";
import { markStartupPhase } from "../platform/startupTrace.ts";
import { environmentCatalog } from "./environments.ts";
import { appAtomRegistry } from "./registry.ts";
import { forgetRelayAccount, rememberRelayAccount } from "./relaySessionRestore.ts";

export interface CloudAccount {
  readonly userId: string;
  readonly email: string | null;
}

/** The signed-in T3 Connect account, or `null`. Read with `useAtomValue`. */
export const cloudAccountAtom = Atom.make<CloudAccount | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:cloud-account"),
);

export const relayEnvironmentDiscovery =
  createRelayEnvironmentDiscoveryAtoms(connectionAtomRuntime);

/** Environments on the account that this device has not added yet. */
export const availableRelayEnvironmentsAtom = Atom.make((get) => {
  const discovery = get(relayEnvironmentDiscovery.stateValueAtom);
  const catalog = get(environmentCatalog.catalogValueAtom);
  const registered = new Set<string>();
  for (const [environmentId, entry] of catalog.entries) {
    if (hasRelayRoute(entry)) registered.add(environmentId);
  }
  return [...discovery.environments.values()].filter(
    (entry) => !registered.has(entry.environment.environmentId),
  );
}).pipe(Atom.withLabel("nitro:available-relay-environments"));

/** False until Clerk has loaded the stored client, like Clerk's `isLoaded`. */
export const cloudAccountLoadedAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:cloud-account-loaded"),
);

/** The account's registered servers, for the T3 Connect profile page. */
export const managedRelayQueries = createManagedRelayQueryManager(relayAtomRuntime, {
  onHostLinked: (registry) =>
    void runAtomCommand(registry, relayEnvironmentDiscovery.refreshAfterMutation, undefined),
});

export const deregisterRelayEnvironment = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:cloud:deregister-environment",
  concurrency: {
    mode: "serial",
    key: (input: { readonly accountId: string; readonly environmentId: EnvironmentId }) =>
      input.accountId,
  },
  execute: (input, registry) => deregisterManagedRelayEnvironment(registry, input),
});

export const decideManagedRelayHostRequestCommand = createRuntimeCommand(relayAtomRuntime, {
  label: "nitro:managed-relay:decide-host-request",
  concurrency: { mode: "serial", key: (input: { readonly accountId: string }) => input.accountId },
  execute: (input: Parameters<typeof managedRelayQueries.decideHostRequest>[1], registry) =>
    managedRelayQueries.decideHostRequest(registry, input),
});

const EMPTY_HOST_REQUESTS_ATOM = Atom.make(
  AsyncResult.success<ReadonlyArray<RelayHostRequest>>([]),
).pipe(Atom.keepAlive, Atom.withLabel("nitro:managed-relay:host-requests:none"));

/** Pending and approved machine requests. Polls while a component reads it. */
export function useManagedRelayHostRequests() {
  const accountId = useAtomValue(managedRelaySessionAtom)?.accountId ?? null;
  const result = useAtomValue(
    accountId === null ? EMPTY_HOST_REQUESTS_ATOM : managedRelayQueries.hostRequestsAtom(accountId),
  );
  return {
    ...readManagedRelaySnapshotState(result),
    accountId,
    refresh: () => {
      if (accountId !== null) managedRelayQueries.refreshHostRequests(appAtomRegistry, accountId);
    },
  };
}

const oauth = resolveNativeCloudOAuthConfig(CLERK_PUBLISHABLE_KEY, CLERK_CLI_OAUTH_CLIENT_ID);
const credentialKey = "t3-connect-oauth";

export const nativeCloudOAuth =
  oauth &&
  createNativeCloudOAuth({
    ...oauth,
    codeFlow: {
      hostedAppUrl: HOSTED_APP_URL,
      target: {
        mobileScheme: t3Platform().getAppBuild().bundleId.endsWith(".dev")
          ? "t3nitro-dev"
          : "t3nitro",
      },
      makePkce: () =>
        Effect.runPromise(makeConnectPkceRequest().pipe(Effect.provide(platformCrypto))),
      authorize: authorizeInBrowser,
    },
    fetch: platformFetch,
    read: async () => t3Platform().getSecureItem(credentialKey) ?? null,
    write: async (value) => {
      if (value === null) t3Platform().removeSecureItem(credentialKey);
      else t3Platform().setSecureItem(credentialKey, value);
    },
  });

const nativeAccountService = createCloudAccountService({
  deactivate,
  detach: deactivate,
  cleanUp: async ({ accountId }) => {
    if (accountId === null) {
      await unregisterPushDevice(async () => {
        await restoreClerkSession();
        return readRelayClerkToken();
      }).catch(() => undefined);
    }
    await clearRelayAccount();
  },
  activate: ({ accountId }) => {
    const account = nativeCloudOAuth!.getSnapshot().account;
    if (account?.sub === accountId)
      activateAccount(accountId, account.email ?? null, nativeCloudOAuth!.readToken);
  },
});

let clerk: T3Clerk | undefined;
const nativeClerk = () => (clerk ??= new T3Clerk());

let started: Promise<void> | undefined;
let retryOnActiveInstalled = false;

function ensureRetryOnActive(): void {
  if (retryOnActiveInstalled) return;
  retryOnActiveInstalled = true;
  onAppStateChange((state) => {
    if (state !== "active") return;
    if (!appAtomRegistry.get(cloudAccountLoadedAtom)) {
      void startCloudAccount().catch(() => undefined);
    } else {
      void nativeCloudOAuth?.refreshAccount().catch(() => undefined);
    }
  });
}

const readRelayClerkToken = async () => {
  markStartupPhase("Clerk relay token started");
  try {
    return (await nativeClerk().getToken(CLERK_RELAY_JWT_TEMPLATE)) ?? null;
  } finally {
    markStartupPhase("Clerk relay token finished");
  }
};

function activate(): void {
  const user = nativeClerk().getUser();
  if (user === undefined) {
    deactivate();
    return;
  }
  activateAccount(user.id, user.primaryEmail ?? null, readRelayClerkToken);
}

function activateAccount(
  userId: string,
  email: string | null,
  readToken: () => Promise<string | null>,
) {
  setManagedRelaySession(appAtomRegistry, {
    accountId: userId,
    readClerkToken: readToken,
  });
  rememberRelayAccount(userId, readToken);
  const managedSession = appAtomRegistry.get(managedRelaySessionAtom);
  setPushRegistrationSession(
    managedSession && {
      accountId: managedSession.accountId,
      readClerkToken: () => Effect.runPromise(managedSession.readClerkToken()),
    },
  );
  appAtomRegistry.set(cloudAccountAtom, { userId, email });
}

function deactivate(): void {
  forgetRelayAccount();
  setPushRegistrationSession(null);
  setManagedRelaySession(appAtomRegistry, null);
  appAtomRegistry.set(cloudAccountAtom, null);
}

function restoreClerkSession(): Promise<void> {
  markStartupPhase("Clerk restore started");
  return nativeClerk()
    .configure(CLERK_PUBLISHABLE_KEY)
    .finally(() => markStartupPhase("Clerk restore finished"));
}

/** Configures Clerk and restores a stored session. Call once at app start; later calls share it. */
export function startCloudAccount(): Promise<void> {
  ensureRetryOnActive();
  started ??= (nativeCloudOAuth ? nativeCloudOAuth.restore() : restoreClerkSession())
    .then(() => {
      if (nativeCloudOAuth) nativeAccountService.attach(nativeCloudAccountSource(nativeCloudOAuth));
      else activate();
      appAtomRegistry.set(cloudAccountLoadedAtom, true);
    })
    .catch((error: unknown) => {
      started = undefined;
      throw error;
    });
  return started;
}

/**
 * Presents the T3 Account sheet (Clerk's sign-in, then its profile with `connectPage` as the
 * "T3 Connect" page). Signing out from the profile drops this device's relay state too.
 * `onAccountSignedIn` runs once the sheet closes on an account that signed in while it was open.
 */
export async function presentCloudAccount(
  connectPage: ViewController,
  onAccountSignedIn?: (accountId: string) => void,
  onDismiss?: () => void,
): Promise<void> {
  await startCloudAccount();
  const before = appAtomRegistry.get(cloudAccountAtom)?.userId ?? null;
  nativeClerk().presentAccount(
    connectPage,
    activate,
    () => void signOutOfConnect().catch(() => undefined),
    () => {
      onDismiss?.();
      const after = appAtomRegistry.get(cloudAccountAtom)?.userId ?? null;
      if (after !== null && after !== before) onAccountSignedIn?.(after);
    },
  );
}

const resetRelayTokenCache = createRuntimeCommand(connectionAtomRuntime, {
  label: "nitro:cloud:reset-relay-token-cache",
  execute: (_input: void) =>
    ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
});

/** Drops relay environments and relay tokens locally, then ends the Clerk session. */
export async function signOutOfConnect(): Promise<void> {
  // Before the session ends, so the relay stops pushing to this device.
  await unregisterPushDevice(nativeCloudOAuth?.readToken ?? readRelayClerkToken).catch(
    () => undefined,
  );
  if (nativeCloudOAuth) {
    await nativeCloudOAuth.signOut();
    return;
  }
  await clearRelayAccount();
  await nativeClerk().signOut();
}

async function clearRelayAccount(): Promise<void> {
  deactivate();
  for (const command of [environmentCatalog.removeRelayEnvironments, resetRelayTokenCache]) {
    const result = await runAtomCommand(appAtomRegistry, command, undefined);
    if (result._tag !== "Success") throw squashAtomCommandFailure(result);
  }
}

/** Adds a discovered relay environment to this device's catalog. */
export async function connectRelayEnvironment(
  environmentId: EnvironmentId,
  label: string,
): Promise<void> {
  const result = await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new RelayConnectionRegistration({
      target: new RelayConnectionTarget({ environmentId, label }),
    }),
  );
  if (result._tag !== "Success") throw squashAtomCommandFailure(result);
}
