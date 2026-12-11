// @effect-diagnostics globalTimers:off - Bounds the external browser session while the native callback is pending.
import type { NativeCloudCodeFlow } from "@t3tools/client-runtime/relay";
import { readConnectAuthorizationCallback } from "@t3tools/shared/connectAuth";
import { Platform } from "nitro-ui-core";
import { t3Platform } from "../platform/native.ts";

let receiveCallback: ((url: string) => boolean) | undefined;

export function receiveConnectBrowserCallback(url: string): boolean {
  return receiveCallback?.(url) ?? false;
}

export const authorizeInBrowser: NativeCloudCodeFlow["authorize"] = async ({
  url,
  redirectUri,
  state,
  signal,
  waiting,
}) => {
  if (signal.aborted) return { type: "cancelled" };
  const platform = t3Platform();
  if (Platform.OS === "ios") {
    const cancel = () => platform.cancelBrowserAuthentication();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      waiting();
      const result = await platform.authenticateInBrowser(
        url,
        new URL(redirectUri).protocol.slice(0, -1),
      );
      return result ? { type: "callback", url: result } : { type: "cancelled" };
    } catch {
      return { type: "unavailable" };
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }

  const callback = Promise.withResolvers<string | null>();
  receiveCallback = (href) => {
    if (!readConnectAuthorizationCallback(href, redirectUri, state)) return false;
    callback.resolve(href);
    return true;
  };
  const cancel = () => callback.resolve(null);
  signal.addEventListener("abort", cancel, { once: true });
  const timeout = setTimeout(cancel, 300_000);
  try {
    waiting();
    if (!(await platform.openURL(url))) return { type: "unavailable" };
    const result = await callback.promise;
    return result ? { type: "callback", url: result } : { type: "cancelled" };
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancel);
    receiveCallback = undefined;
  }
};
