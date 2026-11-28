import { useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";

import { isAndroidWindowFocused } from "../features/agent-awareness/androidNotifications";
import { isAppActive, subscribeAppState } from "./appState";

// Android can cover an active app with the notification shade without changing AppState.
let windowFocused = true;
const windowFocusListeners = new Set<() => void>();
if (Platform.OS === "android") {
  const setWindowFocus = (focused: boolean) => {
    windowFocused = focused;
    for (const listener of windowFocusListeners) listener();
  };
  AppState.addEventListener("blur", () => setWindowFocus(false));
  AppState.addEventListener("focus", () => setWindowFocus(true));
}

export function isAppViewing(): boolean {
  return isAppActive() && (isAndroidWindowFocused() ?? windowFocused);
}

function subscribeAppViewing(onChange: () => void): () => void {
  const unsubscribe = subscribeAppState(onChange);
  windowFocusListeners.add(onChange);
  return () => {
    windowFocusListeners.delete(onChange);
    unsubscribe();
  };
}

export function useAppViewing(): boolean {
  return useSyncExternalStore(subscribeAppViewing, isAppViewing);
}
