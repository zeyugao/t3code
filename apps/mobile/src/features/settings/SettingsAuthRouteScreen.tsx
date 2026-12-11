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

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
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
  const { account, prompt, signingIn, checkingAuthorization } = useNativeCloudOAuth();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the account route owns the current device authorization
  useEffect(() => () => nativeCloudOAuth?.cancelSignIn(), []);

  const signIn = () => {
    setFailed(false);
    signInWithBrowser(() => setFailed(true));
  };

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

  return (
    <View
      className="flex-1 bg-sheet"
      style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}
    >
      <View className="flex-row items-center justify-between gap-2 px-4 py-2">
        <View className="min-w-0 flex-1">
          <AppText className="font-t3-semibold">T3 Connect</AppText>
          {account?.email && <AppText numberOfLines={1}>{account.email}</AppText>}
        </View>
        <Button label={gt`Close`} tone="text" onPress={() => navigation.goBack()} />
      </View>
      {account ? (
        <>
          <T3ConnectProfilePage />
          <View className="px-4 py-2">
            <Button
              label={gt`Sign out`}
              tone="danger"
              onPress={() => void signOut()}
              loading={signingOut}
            />
          </View>
        </>
      ) : (
        <View className="flex-1 justify-center gap-3 px-6 pb-12">
          {prompt && !checkingAuthorization ? (
            <>
              <AppText selectable className="font-t3-semibold">
                {prompt.code}
              </AppText>
              <Button
                label={gt`Open in browser`}
                tone="primary"
                fullWidth
                onPress={() => void Linking.openURL(prompt.url).catch(() => setFailed(true))}
              />
              <AppText selectable className="text-foreground-muted">
                {prompt.verificationUrl}
              </AppText>
              <Button label={gt`Cancel`} tone="text" onPress={oauth.cancelSignIn} />
            </>
          ) : (
            <Button label={gt`Sign in`} tone="primary" onPress={signIn} loading={signingIn} />
          )}
        </View>
      )}
      {failed && (
        <AppText className="px-4 py-2 text-danger">{gt`The action could not be completed. Try again.`}</AppText>
      )}
    </View>
  );
}
