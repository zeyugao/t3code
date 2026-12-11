import { useAuth, useUser } from "@clerk/expo";
import { useNavigation } from "@react-navigation/native";
import {
  createNativeCloudOAuth,
  isNativeCloudSignInActive,
  resolveNativeCloudOAuthConfig,
} from "@t3tools/client-runtime/relay";
import {
  DEFAULT_HOSTED_APP_URL,
  isConnectMobileScheme,
  makeConnectPkceRequest,
} from "@t3tools/shared/connectAuth";
import * as Effect from "effect/Effect";
import Constants from "expo-constants";
import * as Haptics from "expo-haptics";
import { msg } from "gt-react-native";
import { useSyncExternalStore } from "react";
import { AccessibilityInfo, AppState, Platform } from "react-native";

import { m } from "../../i18n/messages";
import { resolveCloudPublicConfig } from "./publicConfig";

const config = resolveCloudPublicConfig();
const oauth = config.relay.url
  ? resolveNativeCloudOAuthConfig(config.clerk.publishableKey, config.clerk.oauthClientId)
  : null;
const key = "t3-connect-oauth";
const secureStore = () => import("expo-secure-store");
const mobileScheme = [Constants.expoConfig?.scheme].flat().find(isConnectMobileScheme);

export const nativeCloudOAuth =
  oauth &&
  createNativeCloudOAuth({
    ...oauth,
    ...(mobileScheme
      ? {
          codeFlow: {
            hostedAppUrl: config.clerk.hostedAppUrl ?? DEFAULT_HOSTED_APP_URL,
            target: { mobileScheme },
            makePkce: async () => {
              const { layer } = await import("./dpop");
              return Effect.runPromise(makeConnectPkceRequest().pipe(Effect.provide(layer)));
            },
            authorize: async ({ url, redirectUri, signal, waiting }) => {
              const browser = await import("expo-web-browser");
              if (signal.aborted) return { type: "cancelled" };
              const dismiss = () => {
                if (Platform.OS === "ios") browser.dismissAuthSession();
              };
              signal.addEventListener("abort", dismiss, { once: true });
              try {
                waiting();
                const result = await browser.openAuthSessionAsync(url, redirectUri);
                return result.type === "success"
                  ? { type: "callback", url: result.url }
                  : { type: "cancelled" };
              } catch {
                return { type: "unavailable" };
              } finally {
                signal.removeEventListener("abort", dismiss);
              }
            },
          },
        }
      : {}),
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
  const { loaded, restoreFailed, account, phase } = useNativeCloudOAuth();
  return {
    isLoaded: (loaded || restoreFailed) && !isNativeCloudSignInActive(phase),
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

/** A sign-in code replaces a browser sign-in that is still waiting. */
export function signInWithBrowser(onError: () => void, deviceOnly = false) {
  const oauth = nativeCloudOAuth!;
  if (!deviceOnly && isNativeCloudSignInActive(oauth.getSnapshot().phase)) return;
  let browserFailed = false;
  let authorizationFailed = false;
  let dismiss: (() => Promise<unknown>) | undefined;
  let removeReturnListener: (() => void) | undefined;

  const showPrompt: NonNullable<Parameters<typeof oauth.signIn>[0]> = (prompt, finish) => {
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
  };

  void (deviceOnly ? oauth.signInWithCode(showPrompt) : oauth.signIn(showPrompt))
    .then(
      async () => {
        await dismiss?.().catch(() => undefined);
        if (oauth.getSnapshot().account) {
          AccessibilityInfo.announceForAccessibility(m(msg("Signed in to T3 Connect")));
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
            () => undefined,
          );
        }
      },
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
  return () => navigation.navigate("SettingsAuth");
}
