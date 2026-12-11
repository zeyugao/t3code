import { useClerk } from "@clerk/react";

import { hasDesktopCloudOAuth } from "../../cloud/desktopCloudOAuth";
import { openDesktopSignIn } from "./desktopCloudOAuthDialogsState";
import { isElectron } from "../../env";
import { resolveClerkSignInProps } from "./authRedirect";
import { retryClerkLoad } from "./clerkLoadFailure";

function useClerkAuthPrompt() {
  const clerk = useClerk();
  const openAuthPrompt = () => {
    if (clerk.status === "error") {
      retryClerkLoad();
      return;
    }
    clerk.openSignIn(resolveClerkSignInProps(window.location.href, isElectron));
  };
  return { openAuthPrompt };
}

const desktopAuthPrompt = { openAuthPrompt: openDesktopSignIn };
const getDesktopAuthPrompt = () => desktopAuthPrompt;

export const useT3ConnectAuthPrompt = hasDesktopCloudOAuth
  ? getDesktopAuthPrompt
  : useClerkAuthPrompt;
