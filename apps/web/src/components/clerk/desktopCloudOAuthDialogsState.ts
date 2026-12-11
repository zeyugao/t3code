import { useSyncExternalStore } from "react";
import { msg } from "gt-react";
import { isNativeCloudSignInActive } from "@t3tools/client-runtime/relay";

import { desktopCloudOAuth } from "../../cloud/desktopCloudOAuth";
import { getMessages } from "gt-react";
import { toastManager } from "../ui/toast";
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

export async function startDesktopSignIn(deviceOnly = false) {
  const { state } = await desktopCloudOAuth.signIn(deviceOnly);
  if (openDialog?.type !== "signIn" || !state.account) return;
  closeDesktopOAuthDialog();
  toastManager.add({
    type: "success",
    title: (await getMessages())(msg("Signed in to T3 Connect")),
    ...(state.account.email ? { description: state.account.email } : {}),
  });
}

export function openDesktopSignIn() {
  if (openDialog?.type === "signIn") return;
  setDialog({ type: "signIn" });
  if (!isNativeCloudSignInActive(desktopCloudOAuth.getSnapshot().phase)) {
    void startDesktopSignIn().catch(() => undefined);
  }
}
export const openDesktopAccount = (page: T3ConnectAccountPageUrl = "t3-connect") =>
  setDialog({ type: "account", page });
export const closeDesktopOAuthDialog = () => setDialog(null);

export function useDesktopOAuthDialog() {
  return useSyncExternalStore(subscribe, () => openDialog);
}
