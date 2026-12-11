import { ClerkProvider, getClerkInstance } from "@clerk/expo";
import { resourceCache } from "@clerk/expo/resource-cache";
import { nativeCloudAccountSource } from "@t3tools/client-runtime/relay";
import * as Effect from "effect/Effect";
import { AppState } from "react-native";
import { tokenCache } from "@clerk/expo/token-cache";
import type { ReactNode } from "react";

import { runtime } from "../../lib/runtime";
import { unregisterAgentAwarenessDeviceForCurrentUser } from "../agent-awareness/remoteRegistration";
import { cloudAccountService, deactivateCloudRelayAccount } from "./cloudAccountService";
import { nativeCloudOAuth } from "./nativeCloudOAuth";
import { resolveCloudPublicConfig, resolveRelayClerkTokenOptions } from "./publicConfig";

const cloudConfig = resolveCloudPublicConfig();
// Build-time constant: null when this build has no cloud config.
const publishableKey = cloudConfig.relay.url ? cloudConfig.clerk.publishableKey : null;

if (nativeCloudOAuth) {
  const account = nativeCloudOAuth;
  cloudAccountService.attach({
    ...nativeCloudAccountSource(account),
    unregisterLegacyDevice: async () => {
      if (!publishableKey) return;
      await runtime
        .runPromise(
          unregisterAgentAwarenessDeviceForCurrentUser(async () => {
            const clerk = getClerkInstance({ publishableKey, tokenCache });
            await clerk.load({ standardBrowser: false });
            return clerk.session ? clerk.session.getToken(resolveRelayClerkTokenOptions()) : null;
          }).pipe(Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.void })),
        )
        .catch(() => undefined);
    },
  });
  const restore = () => void account.restore().catch(() => undefined);
  restore();
  AppState.addEventListener("change", (state) => {
    if (state === "active") void account.refreshAccount().catch(() => undefined);
  });
} else if (publishableKey) {
  // The same native singleton ClerkProvider renders with, so the service
  // observes it for the app's lifetime without a React subscription. Clerk
  // reads the resource cache only when this creates the singleton; without
  // it, a launch load that fails offline is never retried.
  cloudAccountService.attach(
    getClerkInstance({ publishableKey, __experimental_resourceCache: resourceCache }),
  );
} else {
  // Without cloud config no account can ever activate, so drop anything a
  // previous build with cloud enabled left registered.
  deactivateCloudRelayAccount();
}

export function CloudAuthProvider(props: { readonly children: ReactNode }) {
  if (!publishableKey || nativeCloudOAuth) {
    return props.children;
  }

  return (
    <ClerkProvider
      publishableKey={publishableKey}
      tokenCache={tokenCache}
      __experimental_resourceCache={resourceCache}
    >
      {props.children}
    </ClerkProvider>
  );
}
