import { useSyncExternalStore } from "react";

import type { T3ConnectAccountPageUrl } from "./T3ConnectAccountPages";

type Dialog =
  | { readonly type: "signIn" }
  | { readonly type: "account"; readonly page: T3ConnectAccountPageUrl };
let openDialog: Dialog | null = null;
const listeners = new Set<() => void>();

function setDialog(next: Dialog | null) {
  openDialog = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const openDesktopSignIn = () => setDialog({ type: "signIn" });
export const openDesktopAccount = (page: T3ConnectAccountPageUrl = "t3-connect") =>
  setDialog({ type: "account", page });
export const closeDesktopOAuthDialog = () => setDialog(null);

export function useDesktopOAuthDialog() {
  return useSyncExternalStore(subscribe, () => openDialog);
}
