import { act, createContext, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

const header = vi.hoisted(() => ({ options: {} as Record<string, unknown>, split: false }));

vi.mock("react-native", () => ({
  View: (props: { readonly children?: ReactNode }) => props.children,
}));
vi.mock("gt-react-native", () => ({
  useGT: () => (text: unknown) => String(text),
  useLocale: () => "en",
  useMessages: () => (message: string) => message,
}));
vi.mock("@react-navigation/native", () => ({
  NavigationContext: createContext(undefined),
  NavigationRouteContext: createContext({ key: "current", name: "NewTaskProject" }),
}));
// Like React Navigation's setOptions, each write merges over the screen's earlier options.
vi.mock("../../native/StackHeader", () => ({
  NativeStackScreenOptions: (props: { readonly options: Record<string, unknown> }) => {
    header.options = { ...header.options, ...props.options };
    return null;
  },
  useScreenOptionsWriter: () => null,
}));
vi.mock("./Toolbar", () => {
  const Toolbar = (props: { readonly children?: ReactNode }) => props.children;
  return { Toolbar: Object.assign(Toolbar, { Button: () => null, Custom: () => null }) };
});
vi.mock("./AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("./nativeHeaderMenu.ios", () => ({ createNativeHeaderMenu: () => null }));
vi.mock("./ScreenHeaderButton", () => ({
  ScreenHeaderButton: (props: { accessibilityLabel: string; onPress: () => void }) => (
    <button onClick={props.onPress}>{props.accessibilityLabel}</button>
  ),
}));
vi.mock("./useControlTheme", () => ({ useControlTheme: () => ({ colors: {} }) }));
vi.mock("../../native/NativeWorkspaceColumns", () => ({
  useNativeWorkspaceColumnsSupported: () => false,
}));
vi.mock("../../native/native-layout-metrics", () => ({ useDeviceType: () => "phone" }));
vi.mock("../../native/use-native-mail-search-toolbar", () => ({
  useNativeMailSearchToolbar: () => false,
}));
vi.mock("../../features/layout/AdaptiveWorkspaceLayout", () => ({
  useAdaptiveWorkspaceLayout: () => ({ layout: { usesSplitView: header.split } }),
}));
vi.mock("../../features/layout/useSidebarToggle", () => ({ useSidebarToggle: () => null }));
vi.mock("../../features/layout/inspector-bar-store", () => ({
  InspectorCloseContext: createContext(null),
}));
vi.mock("../../features/layout/native-mail-search-toolbar", () => ({
  createNativeMailSearchToolbarItem: () => null,
  NATIVE_MAIL_SEARCH_TOOLBAR_SUPPORTED: false,
}));
vi.mock("../../features/settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeVariables: {} }),
}));

import { AppBar } from "./AppBar";
import { NativeDetailRootKeyContext } from "../../native/v5-workspace-context";

let root: Root | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  root = null;
  header.options = {};
  header.split = false;
});

it("turns swipe-back on again when a guarded form has nothing left to lose", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const appBarRoot = createRoot(container);
  root = appBarRoot;
  const render = (guardBack: boolean) =>
    act(() =>
      appBarRoot.render(<AppBar title="Edit task" onBack={() => {}} guardBack={guardBack} />),
    );

  render(true);
  expect(header.options).toMatchObject({ gestureEnabled: false, headerBackVisible: false });
  expect(container.querySelectorAll("button")).toHaveLength(1);

  render(false);
  expect(header.options).toMatchObject({ gestureEnabled: true, headerBackVisible: true });
  expect(container.querySelectorAll("button")).toHaveLength(0);
});

it("supplies Back only at the root of the split detail stack", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const appBarRoot = createRoot(container);
  root = appBarRoot;
  const goBack = vi.fn();
  header.split = true;
  const render = (rootKey: string) =>
    act(() =>
      appBarRoot.render(
        <NativeDetailRootKeyContext value={rootKey}>
          <AppBar title="Choose project" onBack={goBack} />
        </NativeDetailRootKeyContext>,
      ),
    );

  render("current");
  expect(header.options.headerBackVisible).toBe(false);
  container.querySelector("button")?.click();
  expect(goBack).toHaveBeenCalledOnce();

  render("another");
  expect(header.options.headerBackVisible).toBe(true);
  expect(container.querySelector("button")).toBeNull();
});

it("replaces the native return action with just the split pane's action", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const appBarRoot = createRoot(container);
  root = appBarRoot;
  const returnToChat = vi.fn();
  header.split = true;
  act(() =>
    appBarRoot.render(
      <AppBar
        title="File"
        onBack={() => {}}
        backInSplitView={{
          accessibilityLabel: "Return to chat",
          icon: "chevron.left",
          onPress: returnToChat,
        }}
      />,
    ),
  );
  expect(header.options.headerBackVisible).toBe(false);
  expect(container.querySelectorAll("button")).toHaveLength(1);
  container.querySelector("button")?.click();
  expect(returnToChat).toHaveBeenCalledOnce();
});
