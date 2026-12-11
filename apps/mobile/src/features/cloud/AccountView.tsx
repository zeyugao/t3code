import { Linking, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useGT } from "gt-react-native";
import { isNativeCloudSignInActive } from "@t3tools/client-runtime/relay";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { runtime } from "../../lib/runtime";
import { unregisterAgentAwarenessDeviceForCurrentUser } from "../agent-awareness/remoteRegistration";
import { nativeCloudOAuth, signInWithBrowser, useNativeCloudOAuth } from "./nativeCloudOAuth";

import { useAuth } from "@clerk/expo";
import {
  AuthView,
  type UserProfileCustomPage,
  UserProfileView,
} from "@clerk/expo/native-components";
import { useEffect, useState } from "react";

import { T3ConnectProfilePage } from "./T3ConnectProfilePage";

const USER_PROFILE_CUSTOM_PAGES = [
  {
    path: "t3-connect",
    label: "T3 Connect",
    icon: "globe",
    content: <T3ConnectProfilePage />,
  },
] satisfies UserProfileCustomPage[];

/** Sign-in or the profile. Signing in or out finishes its job, so it closes. */
export function AccountView(props: { readonly onClose: () => void }) {
  return nativeCloudOAuth ? (
    <NativeOAuthAccountScreen {...props} />
  ) : (
    <ClerkAccountView {...props} />
  );
}
function ClerkAccountView(props: { readonly onClose: () => void }) {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  // Fixed once Clerk loads, so signing out closes the profile instead of flashing the
  // sign-in form, and signing in closes before onboarding presents its own sheet.
  const [shownSignedIn, setShownSignedIn] = useState<boolean | null>(null);
  if (isLoaded && shownSignedIn === null) setShownSignedIn(isSignedIn === true);
  const { onClose } = props;

  // Clerk reports sign-in and sign-out only through its auth store (the native views and the
  // T3 Connect page can each change it), so this follows that store.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the sheet when Clerk's auth store reports a sign-in or sign-out
  useEffect(() => {
    if (shownSignedIn !== null && isLoaded && (isSignedIn === true) !== shownSignedIn) onClose();
  }, [isLoaded, isSignedIn, onClose, shownSignedIn]);

  return (
    <View collapsable={false} className="flex-1 overflow-hidden bg-sheet">
      {shownSignedIn === null ? null : shownSignedIn ? (
        <UserProfileView
          customPages={USER_PROFILE_CUSTOM_PAGES}
          isDismissible={false}
          onHostBack={onClose}
        />
      ) : (
        <AuthView isDismissible={false} onHostBack={onClose} />
      )}
    </View>
  );
}
function NativeOAuthAccountScreen({ onClose }: { readonly onClose: () => void }) {
  const oauth = nativeCloudOAuth!;
  const { account, prompt, phase } = useNativeCloudOAuth();
  const busy = isNativeCloudSignInActive(phase);

  const insets = useSafeAreaInsets();
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [openedSignedOut] = useState(account === null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the account route owns the current device authorization
  useEffect(() => () => nativeCloudOAuth?.cancelSignIn(), []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the sign-in sheet when the external authorization completes
  useEffect(() => {
    if (openedSignedOut && account && phase === "idle") onClose();
  }, [openedSignedOut, account, phase, onClose]);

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
        () => onClose(),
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
        <SheetHeader
          presentation="inline"
          title="T3 Connect"
          subtitle={account.email}
          onClose={onClose}
        />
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
      <SheetHeader presentation="inline" title="T3 Connect" onClose={onClose} />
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
