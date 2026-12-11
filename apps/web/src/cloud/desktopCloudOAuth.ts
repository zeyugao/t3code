import { useAuth } from "@clerk/react";
import {
  emptyNativeCloudOAuthState,
  type NativeCloudOAuthState,
} from "@t3tools/client-runtime/relay";
import { useSyncExternalStore } from "react";

const bridge = typeof window === "undefined" ? undefined : window.desktopBridge?.cloudOAuth;
export const hasDesktopCloudOAuth = bridge !== undefined;

let state: NativeCloudOAuthState = emptyNativeCloudOAuthState;
const listeners = new Set<() => void>();

function publish(next: NativeCloudOAuthState) {
  state = next;
  for (const listener of listeners) listener();
}

export const desktopCloudOAuth = {
  getSnapshot: () => state,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  async restore() {
    const before = state;
    const result = await bridge!.run("restore");
    if (state === before) publish(result.state);
  },
  observe: () => bridge!.subscribe(publish),
  readToken: async () => (await bridge!.run("readToken")).token ?? null,
  signIn: (deviceOnly = false) => bridge!.run(deviceOnly ? "signInWithCode" : "signIn"),
  cancelSignIn: () => bridge!.run("cancelSignIn"),
  signOut: () => bridge!.run("signOut"),
};

export function useDesktopCloudOAuth() {
  return useSyncExternalStore(desktopCloudOAuth.subscribe, desktopCloudOAuth.getSnapshot);
}

function useOAuthAuth(_options?: Parameters<typeof useAuth>[0]) {
  const { account, loaded, restoreFailed } = useDesktopCloudOAuth();
  return {
    isLoaded: loaded || restoreFailed,
    isSignedIn: loaded ? account !== null : undefined,
    userId: account?.sub ?? null,
    getToken: (_options?: Parameters<ReturnType<typeof useAuth>["getToken"]>[0]) =>
      desktopCloudOAuth.readToken(),
  };
}

function useWebAuth(options?: Parameters<typeof useAuth>[0]) {
  return useAuth(options);
}

export const useConnectAuth = hasDesktopCloudOAuth ? useOAuthAuth : useWebAuth;
