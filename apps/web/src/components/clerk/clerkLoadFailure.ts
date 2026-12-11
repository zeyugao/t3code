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
  // Clerk never retries a failed script load. managedAuth starts it over when the
  // network returns; for any other failure a reload is the only recovery.
  window.location.reload();
}
