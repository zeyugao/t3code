import { useClerk } from "@clerk/react";
import {
  type CloudAccountSource,
  createCloudAccountService,
  nativeCloudAccountSource,
  ManagedRelay,
  setManagedRelaySession,
} from "@t3tools/client-runtime/relay";
import {
  reportAtomCommandResult,
  runAtomCommand,
  settleAsyncResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { useEffect, type ReactNode } from "react";

import { environmentCatalog } from "../connection/catalog";
import { runtime } from "../lib/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { desktopCloudOAuth } from "./desktopCloudOAuth";
import { resolveRelayClerkTokenOptions } from "./publicConfig";

export function deactivateManagedRelayAuthentication(): void {
  setManagedRelaySession(appAtomRegistry, null);
}

export function activateManagedRelayAuthentication(
  accountId: string,
  readClerkToken: () => Promise<string | null>,
): void {
  setManagedRelaySession(appAtomRegistry, {
    accountId,
    readClerkToken,
  });
}

type CloudSource = CloudAccountSource & {
  readonly session?: ReturnType<typeof useClerk>["session"];
  readonly readToken?: () => Promise<string | null>;
};

function cloudTokenReader(source: CloudSource): () => Promise<string | null> {
  return (
    source.readToken ??
    (async () =>
      source.session ? await source.session.getToken(resolveRelayClerkTokenOptions()) : null)
  );
}

// A failed route removal fails the switch, so the next account never activates over the old routes.
async function cleanUpManagedRelayAccount(): Promise<void> {
  const [removal, tokenReset] = await Promise.all([
    runAtomCommand(appAtomRegistry, environmentCatalog.removeRelayEnvironments, undefined, {
      reportFailure: false,
      reportDefect: false,
    }),
    settleAsyncResult(() =>
      runtime.runPromiseExit(
        ManagedRelay.ManagedRelayClient.pipe(Effect.flatMap((client) => client.resetTokenCache)),
      ),
    ),
  ]);
  reportAtomCommandResult(tokenReset, { label: "cloud account cleanup" });
  if (removal._tag !== "Success") throw squashAtomCommandFailure(removal);
}

const managedRelayAccountService = createCloudAccountService<CloudSource>({
  deactivate: deactivateManagedRelayAuthentication,
  detach: deactivateManagedRelayAuthentication,
  cleanUp: cleanUpManagedRelayAccount,
  activate: ({ source, accountId }) =>
    activateManagedRelayAuthentication(accountId, cloudTokenReader(source)),
});

export function ManagedRelayAuthProvider({ children }: { readonly children: ReactNode }) {
  // ClerkProvider creates the Clerk instance and owns its lifetime, so the
  // account service observes it for as long as this provider is mounted.
  const clerk = useClerk();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches the Clerk instance to the managed relay account service for the provider's lifetime
  useEffect(() => managedRelayAccountService.attach(clerk), [clerk]);
  return children;
}

export function DesktopRelayAuthProvider({ children }: { readonly children: ReactNode }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the Electron account service for the renderer's lifetime
  useEffect(() => {
    const unobserve = desktopCloudOAuth.observe();
    const detach = managedRelayAccountService.attach(nativeCloudAccountSource(desktopCloudOAuth));
    const restore = () => {
      if (!desktopCloudOAuth.getSnapshot().loaded)
        void desktopCloudOAuth.restore().catch(() => undefined);
    };
    restore();
    window.addEventListener("focus", restore);
    return () => {
      window.removeEventListener("focus", restore);
      unobserve();
      detach();
    };
  }, []);
  return children;
}
