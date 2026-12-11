import { RouterProvider } from "@tanstack/react-router";
import type { ComponentType, ReactNode } from "react";

import { ElectronBrowserHost } from "./browser/ElectronBrowserHost";
import { QuitHoldOverlay } from "./components/QuitHoldOverlay";
import { I18nProvider } from "./i18n/I18nProvider";
import { AppAtomRegistryProvider } from "./rpc/atomRegistry";
import type { AppRouter } from "./router";

// Keep webviews outside the router but inside its atom registry so route changes preserve them.
export function AppRoot({
  router,
  managedAuth,
}: {
  readonly router: AppRouter;
  readonly managedAuth?: {
    readonly Shell: ComponentType<{
      readonly publishableKey: string;
      readonly children: ReactNode;
    }>;
    readonly publishableKey: string;
  } | null;
}) {
  const content = (
    <>
      <RouterProvider router={router} />
      <ElectronBrowserHost />
      <QuitHoldOverlay />
    </>
  );
  return (
    <I18nProvider>
      <AppAtomRegistryProvider>
        {managedAuth ? (
          <managedAuth.Shell publishableKey={managedAuth.publishableKey}>
            {content}
          </managedAuth.Shell>
        ) : (
          content
        )}
      </AppAtomRegistryProvider>
    </I18nProvider>
  );
}
