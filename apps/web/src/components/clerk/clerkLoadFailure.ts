import { useClerk } from "@clerk/react";

import { hasDesktopCloudOAuth } from "../../cloud/desktopCloudOAuth";

export function useClerkLoadFailed() {
  return useClerk().status === "error";
}

export function useConnectAuthLoadFailed() {
  const clerkLoadFailed = useClerkLoadFailed();
  return !hasDesktopCloudOAuth && clerkLoadFailed;
}

export function retryClerkLoad() {
  // Clerk caches its failed script load for the life of the page and never
  // retries, so a reload is the only recovery.
  window.location.reload();
}
