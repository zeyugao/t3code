import { passkeys } from "@clerk/electron/passkeys";
import { ClerkProvider } from "@clerk/electron/react";
import type { ReactNode } from "react";

import { hasDesktopCloudOAuth } from "../../cloud/desktopCloudOAuth";
import { DesktopCloudOAuthDialogs } from "./DesktopCloudOAuthDialogs";
import { DesktopRelayAuthProvider, ManagedRelayAuthProvider } from "../../cloud/managedAuth";
import { clerkAppearance } from "./clerkAppearance";

/** Load only lazily inside desktop; clerk-js is statically bundled and would otherwise enter every
 * client's startup graph. */
export default function ElectronManagedAuthShell({
  publishableKey,
  children,
}: {
  readonly publishableKey: string;
  readonly children: ReactNode;
}) {
  return (
    <ClerkProvider appearance={clerkAppearance} publishableKey={publishableKey} passkeys={passkeys}>
      {hasDesktopCloudOAuth ? (
        <DesktopRelayAuthProvider>
          {children}
          <DesktopCloudOAuthDialogs />
        </DesktopRelayAuthProvider>
      ) : (
        <ManagedRelayAuthProvider>{children}</ManagedRelayAuthProvider>
      )}
    </ClerkProvider>
  );
}
