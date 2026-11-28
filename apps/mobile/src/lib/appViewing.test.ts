import { expect, it, vi } from "vite-plus/test";

import { isAppViewing } from "./appViewing";

const { appState, windowEvents } = vi.hoisted(() => ({
  appState: { currentState: "active", nativeFocus: undefined as boolean | undefined },
  windowEvents: new Map<string, () => void>(),
}));

vi.mock("../features/agent-awareness/androidNotifications", () => ({
  isAndroidWindowFocused: () => appState.nativeFocus,
}));

vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return appState.currentState;
    },
    addEventListener: (event: string, listener: () => void) => {
      windowEvents.set(event, listener);
      return { remove: () => windowEvents.delete(event) };
    },
  },
  Platform: { OS: "android" },
}));

it("does not count the Android notification shade as viewing an otherwise active app", () => {
  expect(isAppViewing()).toBe(true);
  appState.nativeFocus = false;
  expect(isAppViewing()).toBe(false);
  appState.nativeFocus = undefined;
  windowEvents.get("blur")!();
  expect(appState.currentState).toBe("active");
  expect(isAppViewing()).toBe(false);
  windowEvents.get("focus")!();
  expect(isAppViewing()).toBe(true);
  appState.currentState = "background";
  expect(isAppViewing()).toBe(false);
});
