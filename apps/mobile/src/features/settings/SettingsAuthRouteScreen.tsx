import { useAuth } from "@clerk/expo";
import {
  AuthView,
  type UserProfileCustomPage,
  UserProfileView,
} from "@clerk/expo/native-components";
import { useNavigation } from "@react-navigation/native";
import { useEffect, useState } from "react";
import { Linking, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useGT } from "gt-react-native";
import { isNativeCloudSignInActive } from "@t3tools/client-runtime/relay";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { runtime } from "../../lib/runtime";
import { unregisterAgentAwarenessDeviceForCurrentUser } from "../agent-awareness/remoteRegistration";
import {
  nativeCloudOAuth,
  signInWithBrowser,
  useNativeCloudOAuth,
} from "../cloud/nativeCloudOAuth";

import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { T3ConnectProfilePage } from "../cloud/T3ConnectProfilePage";

const USER_PROFILE_CUSTOM_PAGES = [
  {
    path: "t3-connect",
    label: "T3 Connect",
    icon: "globe",
    content: <T3ConnectProfilePage />,
  },
] satisfies UserProfileCustomPage[];

// Without cloud config the app has no entry point here and appLinking drops the deep link.
export function SettingsAuthRouteScreen() {
  if (!hasCloudPublicConfig()) return null;
  return nativeCloudOAuth ? <NativeOAuthAccountScreen /> : <ConfiguredSettingsAuthRouteScreen />;
}

function ConfiguredSettingsAuthRouteScreen() {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  const navigation = useNavigation();
  const handleHostBack = () => navigation.goBack();
  // Once signed in, stay on the profile view so signing out pops back instead of
  // flashing the sign-in form.
  const [hasBeenSignedIn, setHasBeenSignedIn] = useState(isSignedIn === true);
  if (isSignedIn && !hasBeenSignedIn) setHasBeenSignedIn(true);

  // Clerk reports sign-out only through its auth store (the native profile view
  // and the T3 Connect page can both sign out), so this follows that store.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pops the navigator when Clerk's auth store reports a sign-out from the profile view or Connect page
  useEffect(() => {
    if (hasBeenSignedIn && isLoaded && isSignedIn === false) {
      navigation.goBack();
    }
  }, [hasBeenSignedIn, isLoaded, isSignedIn, navigation]);

  return (
    <View collapsable={false} className="flex-1 overflow-hidden bg-sheet">
      {isLoaded ? (
        hasBeenSignedIn ? (
          <UserProfileView
            customPages={USER_PROFILE_CUSTOM_PAGES}
            isDismissible={false}
            onHostBack={handleHostBack}
          />
        ) : (
          <AuthView isDismissible={false} onHostBack={handleHostBack} />
        )
      ) : null}
    </View>
  );
}

function NativeOAuthAccountScreen() {
  const oauth = nativeCloudOAuth!;
  const { account, prompt, phase } = useNativeCloudOAuth();
  const busy = isNativeCloudSignInActive(phase);
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [openedSignedOut] = useState(account === null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the account route owns the current device authorization
  useEffect(() => () => nativeCloudOAuth?.cancelSignIn(), []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the sign-in sheet when the external authorization completes
  useEffect(() => {
    if (openedSignedOut && account && phase === "idle") navigation.goBack();
  }, [openedSignedOut, account, phase, navigation]);

  const signIn = (deviceOnly = false) => {
    setFailed(false);
    signInWithBrowser(() => setFailed(true), deviceOnly);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening the sheet signed out starts the browser sign-in
  useEffect(() => {
    if (openedSignedOut) signInWithBrowser(() => setFailed(true));
  }, [openedSignedOut]);

  const signOut = async () => {
    setFailed(false);
    setSigningOut(true);
    await runtime
      .runPromise(unregisterAgentAwarenessDeviceForCurrentUser(oauth.readToken))
      .then(() => oauth.signOut())
      .then(
        () => navigation.goBack(),
        () => setFailed(true),
      );
    setSigningOut(false);
  };

  const error = (failed || phase === "error") && (
    <AppText className="text-center text-danger">{gt`The action could not be completed. Try again.`}</AppText>
  );

  if (account && !openedSignedOut) {
    return (
      <View className="flex-1 bg-clerk-page" style={{ paddingBottom: insets.bottom }}>
        <AppBar title="T3 Connect" subtitle={account.email} onClose={() => navigation.goBack()} />
        <T3ConnectProfilePage />
        <View className="gap-2 px-4 py-3">
          {error}
          <Button
            label={gt`Sign out`}
            tone="danger"
            fullWidth
            onPress={() => void signOut()}
            loading={signingOut}
          />
        </View>
      </View>
    );
  }

  return (
    <View className="flex-1 bg-sheet" style={{ paddingBottom: insets.bottom }}>
      <AppBar title="T3 Connect" onClose={() => navigation.goBack()} />
      <View className="flex-1 justify-center gap-3 px-6 pb-12">
        {(busy || account) && (
          <View
            accessibilityLiveRegion="polite"
            className="flex-row items-center justify-center gap-2"
          >
            <AppActivityIndicator size="small" />
            <AppText className="text-foreground-muted">
              {phase === "starting"
                ? gt`Opening sign-in…`
                : phase === "verifying" || !busy
                  ? gt`Checking sign-in…`
                  : gt`Waiting for sign-in in your browser…`}
            </AppText>
          </View>
        )}
        {prompt && phase === "waiting" ? (
          <>
            <View className="items-center gap-1 rounded-2xl bg-grouped-card px-4 py-4">
              <AppText selectable className="font-mono text-2xl font-t3-semibold">
                {prompt.code}
              </AppText>
              <AppText selectable className="text-center text-sm text-foreground-muted">
                {prompt.verificationUrl}
              </AppText>
            </View>
            <Button
              label={gt`Open in browser`}
              tone="primary"
              fullWidth
              onPress={() => void Linking.openURL(prompt.url).catch(() => setFailed(true))}
            />
            <Button
              label={gt`Copy code`}
              fullWidth
              onPress={() => copyTextWithHaptic(prompt.code)}
            />
            <Button label={gt`Cancel`} tone="text" fullWidth onPress={oauth.cancelSignIn} />
          </>
        ) : busy || account ? (
          phase === "waiting" && (
            <Button
              label={gt`Use a sign-in code`}
              tone="text"
              fullWidth
              onPress={() => signIn(true)}
            />
          )
        ) : (
          <>
            <Button label={gt`Sign in`} tone="primary" fullWidth onPress={() => signIn()} />
            <Button
              label={gt`Use a sign-in code`}
              tone="text"
              fullWidth
              onPress={() => signIn(true)}
            />
          </>
        )}
        {error}
      </View>
    </View>
  );
}
