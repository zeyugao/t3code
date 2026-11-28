import { describe, expect, it, vi } from "vite-plus/test";

import { isAppViewing, readReduceMotionEnabled, subscribeReduceMotion } from "./appState";

const { appState, native, windowEvents } = vi.hoisted(() => ({
  appState: { currentState: "active", nativeFocus: undefined as boolean | undefined },
  native: { enabled: false, listeners: new Set<(enabled: boolean) => void>() },
  windowEvents: new Map<string, () => void>(),
}));

vi.mock("../features/agent-awareness/androidNotifications", () => ({
  isAndroidWindowFocused: () => appState.nativeFocus,
}));

vi.mock("react-native", () => ({
  AccessibilityInfo: {
    addEventListener: (_event: string, listener: (enabled: boolean) => void) => {
      native.listeners.add(listener);
      return { remove: () => native.listeners.delete(listener) };
    },
    isReduceMotionEnabled: () => Promise.resolve(native.enabled),
  },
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

describe("reduce motion store", () => {
  it("reseeds from native after observation stops and restarts", async () => {
    native.enabled = false;
    const unsubscribe = subscribeReduceMotion(() => undefined);
    await Promise.resolve();
    expect(readReduceMotionEnabled()).toBe(false);
    unsubscribe();

    // Changed while nobody listened: no event reaches the store.
    native.enabled = true;
    const unsubscribeAgain = subscribeReduceMotion(() => undefined);
    // Unknown until the reseed lands, which reads as reduced, not the stale false.
    expect(readReduceMotionEnabled()).toBe(true);
    await Promise.resolve();
    expect(readReduceMotionEnabled()).toBe(true);
    unsubscribeAgain();
  });

  it("ignores a seed that resolves after the last unsubscribe", async () => {
    native.enabled = false;
    subscribeReduceMotion(() => undefined)();
    await Promise.resolve();
    expect(readReduceMotionEnabled()).toBe(true);
  });
});
