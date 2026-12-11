import { useAuth, useUser } from "@clerk/expo";
import { useNavigation } from "@react-navigation/native";
import {
  createNativeCloudOAuth,
  resolveNativeCloudOAuthConfig,
} from "@t3tools/client-runtime/relay";
import { useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";

import { resolveCloudPublicConfig } from "./publicConfig";

const config = resolveCloudPublicConfig();
const oauth = config.relay.url
  ? resolveNativeCloudOAuthConfig(config.clerk.publishableKey, config.clerk.oauthClientId)
  : null;
const key = "t3-connect-oauth";
const secureStore = () => import("expo-secure-store");

export const nativeCloudOAuth =
  oauth &&
  createNativeCloudOAuth({
    ...oauth,
    read: async () => (await secureStore()).getItemAsync(key),
    write: async (value) => {
      const store = await secureStore();
      if (value === null) await store.deleteItemAsync(key);
      else
        await store.setItemAsync(key, value, {
          keychainAccessible: store.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
        });
    },
  });

export function useNativeCloudOAuth() {
  const account = nativeCloudOAuth!;
  return useSyncExternalStore(account.subscribe, account.getSnapshot);
}

function useOAuthAuth(_options?: Parameters<typeof useAuth>[0]) {
  const { loaded, restoreFailed, account, checkingAuthorization } = useNativeCloudOAuth();
  return {
    isLoaded: (loaded || restoreFailed) && !checkingAuthorization,
    isSignedIn: loaded ? account !== null : undefined,
    userId: account?.sub ?? null,
    getToken: (_options?: Parameters<ReturnType<typeof useAuth>["getToken"]>[0]) =>
      nativeCloudOAuth!.readToken(),
  };
}

function useOAuthEmail() {
  return useNativeCloudOAuth().account?.email;
}

function useClerkEmail() {
  return useUser().user?.primaryEmailAddress?.emailAddress;
}

export const useConnectAuth = nativeCloudOAuth ? useOAuthAuth : useAuth;
export const useConnectAccountEmail = nativeCloudOAuth ? useOAuthEmail : useClerkEmail;

export function signInWithBrowser(onError: () => void) {
  const oauth = nativeCloudOAuth!;
  if (oauth.getSnapshot().signingIn) return;
  let browserFailed = false;
  let authorizationFailed = false;
  let dismiss: (() => Promise<unknown>) | undefined;
  let removeReturnListener: (() => void) | undefined;

  void oauth
    .signIn((prompt, finish) => {
      void import("expo-web-browser")
        .then(async (browser) => {
          if (oauth.getSnapshot().prompt !== prompt) return;
          if (Platform.OS === "ios") {
            dismiss = () => browser.dismissBrowser();
          } else if (Platform.OS === "android") {
            // Android reports that the tab opened before the user returns to this Activity.
            let leftApp = false;
            const connection = AppState.addEventListener("change", (state) => {
              if (state === "background") leftApp = true;
              if (state === "active" && leftApp) finish();
            });
            removeReturnListener = () => connection.remove();
          }

          const result = await browser.openBrowserAsync(prompt.url, {
            // A full-screen Safari presentation keeps the login from being pulled down.
            presentationStyle: browser.WebBrowserPresentationStyle.FULL_SCREEN,
            dismissButtonStyle: "close",
          });
          dismiss = undefined;
          if (result.type !== "opened") finish();
        })
        .catch(() => {
          dismiss = undefined;
          if (!authorizationFailed && !oauth.getSnapshot().account) {
            browserFailed = true;
            onError();
          }
        });
    })
    .then(
      () => dismiss?.().catch(() => undefined),
      async () => {
        authorizationFailed = true;
        await dismiss?.().catch(() => undefined);
        if (!browserFailed) onError();
      },
    )
    .finally(() => removeReturnListener?.());
}

export function useOpenT3Account() {
  const navigation = useNavigation();
  return () => {
    const showAccount = () => navigation.navigate("SettingsAuth");
    if (!nativeCloudOAuth || nativeCloudOAuth.getSnapshot().account) {
      showAccount();
      return;
    }
    signInWithBrowser(showAccount);
  };
}
