import { useGT } from "gt-react-native";
import {
  createNavigatorFactory,
  NavigationContext,
  NavigationProvider,
  NavigationRouteContext,
  StackRouter,
  useNavigationBuilder,
  usePreventRemoveContext,
  useTheme,
  type NavigatorTypeBagBase,
  type ParamListBase,
  type StackActionHelpers,
  type StackNavigationState,
  type StackRouterOptions,
  type StaticConfig,
  type TypedNavigator,
} from "@react-navigation/native";
import {
  NativeStackView,
  type NativeStackNavigationEventMap,
  type NativeStackNavigationOptions,
  type NativeStackNavigatorProps,
  type NativeStackTypeBag,
} from "@react-navigation/native-stack";
import {
  Fragment,
  use,
  useCallback,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { withKnownPullRequestSummary } from "../../state/use-thread-pr";
import {
  currentWorkspaceSelections,
  workspaceSelectionCheck,
} from "./workspace/workspace-selection-store";
import { workspaceTabColumns, workspaceTabPage } from "./workspace/workspace-tab-navigation";
import { Platform, StyleSheet, View } from "react-native";
import { Split, Stack, type SplitHostCommands } from "react-native-screens";
import { SafeAreaView } from "react-native-safe-area-context";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { INSPECTOR_MIN_MAIN_WIDTH, nativeSidebarColumnWidth } from "../../lib/layout";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { WorkspaceTabsProvider, useWorkspaceTabs } from "./workspace/WorkspaceTabsContext";
import { WorkspaceNativeTabs } from "./workspace/WorkspaceNativeTabs.ios";
import { WorkspaceTabDock } from "./workspace/WorkspaceTabDock";
import { NAVIGATION_TAB_ORDER } from "./workspace/navigation-tab-order";
import { workspaceUsesColumns } from "./workspace/workspace-tabs-state";
import { useWorkspaceCompose } from "./workspace/useWorkspaceCompose";
import { ThreadFileViewContext, type FileLayout } from "../files/thread-file-view";
import { selectedIssueKeyOf } from "../issues/issueParams";
import { isSettingsRoute, settingsOpenIn } from "../settings/settings-navigation";
import { workspaceRoutesOf } from "./workspace-overlay-routes";
import { WorkspaceVisibleRouteContext } from "./workspace-presentation-context";
import { setNativelyPoppingWorkspaceRoute } from "./workspace/workspace-detail-selection";
import {
  createThreadScreenStore,
  SharedThreadScreenContext,
  ThreadScreenOutlet,
  type ThreadScreenStore,
} from "../threads/ThreadScreenHost";
import { useCollapsedSplitColumn } from "./useCollapsedSplitColumn";
import { useDeviceType, useNativeLayoutMetrics } from "../../native/native-layout-metrics";

import { useAdaptiveWorkspaceLayout, useWorkspacePaneState } from "./AdaptiveWorkspaceLayout";
import { WorkspacePaneDivider } from "./workspace-pane-divider";
import { WorkspaceEmptyDetail } from "./WorkspaceEmptyDetail";
import { NativeColumnContent as ColumnContent } from "../../native/NativeColumnContent.ios";
import {
  modalEnvelopeOptions,
  V5CardStackView,
  V5StackView,
} from "../../native/createV5StackNavigator.ios";
import {
  useNativeWorkspaceColumnsReady,
  useNativeWorkspaceColumnsSupported,
} from "../../native/NativeWorkspaceColumns";
import { useGoneOnUnmount, useNativeStackScreens } from "../../native/useNativeStackScreens";
import { V5StackHeader } from "../../native/V5StackHeader.ios";
import { InspectorColumnScreens } from "./inspector-host";
import { PaneContext } from "../../components/ui/Pane";
import { useWorkspaceSidebarHeaderItem } from "./useWorkspaceSidebarHeaderItem";
import type { AppNativeStackNavigationOptions } from "../../native/StackHeader";
import {
  filesBesideChat,
  nativeWorkspacePopAction,
  projectWorkspaceStack,
  partitionStackPresentations,
  reconcileStackScreens,
  isPresentedRoute,
} from "../../native/workspace-stack-projection";
import {
  NativeDetailRootKeyContext,
  NativePrimaryColumnContext,
  NativeWorkspaceInspectorContext,
  NativeWorkspaceModeContext,
  NativeWorkspaceTabActivityContext,
  WorkspaceSlotOptionsContext,
  slotScreenOptions,
} from "../../native/v5-workspace-context";

type ViewProps = ComponentProps<typeof NativeStackView>;
type Descriptor = ViewProps["descriptors"][string];
type Route = ViewProps["state"]["routes"][number];

type ScreenLayout = NativeStackNavigatorProps["screenLayout"];

const isPullRequestRoute = (route: Route) =>
  route.name === "PullRequest" ||
  route.name === "PullRequestFile" ||
  route.name === "PullRequestFiles";

const isIssueRoute = (route: Route) => route.name.startsWith("Issue");

/** Beside the list, the first Settings page shows on one native screen that swaps its content. */
const SETTINGS_DETAIL_SCREEN = "settings-detail";
const EMPTY_DETAIL_SCREEN = "workspace-empty";

/** One store per chat, kept for as long as its native screen. */
function chatStores(
  routes: readonly Route[],
  previous?: ReadonlyMap<string, ThreadScreenStore>,
): ReadonlyMap<string, ThreadScreenStore> {
  return new Map(
    routes
      .filter((route) => route.name === "Thread")
      .map((route) => [route.key, previous?.get(route.key) ?? createThreadScreenStore()]),
  );
}

/** A chat, drawn once for its own route and for the files shown beside it. */
function ChatScreen(props: {
  readonly chatKey: string;
  /** The route the chat acts for: the file in front, or its own. */
  readonly front: Descriptor;
  readonly store: ThreadScreenStore;
  readonly screenLayout: ScreenLayout;
}) {
  const { chatKey, front } = props;
  const theme = useTheme();
  const slot = use(WorkspaceSlotOptionsContext);
  const setSlotOptions = slot?.set;
  // The header belongs to the chat's native screen, whichever route is in front.
  const setChatOptions = useCallback(
    (_routeKey: string, options: object) => setSlotOptions?.(chatKey, options),
    [chatKey, setSlotOptions],
  );
  const outlet = <ThreadScreenOutlet store={props.store} />;
  return (
    <WorkspaceSlotOptionsContext value={slot && { ...slot, set: setChatOptions }}>
      <NavigationProvider route={front.route} navigation={front.navigation}>
        {props.screenLayout?.({
          route: front.route,
          navigation: front.navigation,
          options: front.options,
          theme,
          children: outlet,
        }) ?? outlet}
      </NavigationProvider>
    </WorkspaceSlotOptionsContext>
  );
}

function ColumnScreen(props: {
  readonly descriptor: Descriptor;
  /** The file in front beside this chat, which then acts for it. */
  readonly front?: Descriptor;
  /** The thread screen this route publishes to: its own, or that of the chat beside it. */
  readonly chat?: { readonly key: string; readonly store: ThreadScreenStore };
  readonly publishesChat?: boolean;
  readonly fileView?: FileLayout;
  readonly onFileViewChange?: (key: string, view: FileLayout) => void;
  /** This file is back beside its chat, but its own screen is still sliding away. */
  readonly fileLeaving?: boolean;
  readonly screenLayout?: ScreenLayout;
  readonly screenKey?: string;
  readonly primary?: boolean;
  readonly attached?: boolean;
  readonly animatesPush?: boolean;
  readonly onWillAppear?: () => void;
  /** The screen disappeared, left the native stack or unmounted. */
  readonly onGone?: () => void;
  readonly selectedThreadKey?: string | null;
  readonly selectedPullRequestKey?: string | null;
  readonly selectedIssueKey?: string | null;
  readonly onDismiss: (routeKey: string, native: boolean) => void;
  readonly onAppearance: (
    type: "willAppear" | "didAppear" | "willDisappear" | "didDisappear",
    key: string,
  ) => void;
  readonly navigation: ViewProps["navigation"];
  readonly footer?: ReactNode;
}) {
  const { descriptor } = props;
  const { preventedRoutes } = usePreventRemoveContext();
  const { layout } = useAdaptiveWorkspaceLayout();
  // A collapsed split shows the primary column as the page itself, not as a sidebar.
  const sidebar = props.primary === true && layout.usesSplitView;
  // Options a screen set inside this workspace tab slot, over its route's.
  const options = slotScreenOptions(
    use(WorkspaceSlotOptionsContext),
    descriptor.route.key,
    descriptor.options,
  );
  const [presented, setPresented] = useState(false);
  const primaryColumn = props.primary
    ? {
        presented,
        selectedThreadKey: props.selectedThreadKey ?? null,
        selectedPullRequestKey: props.selectedPullRequestKey ?? null,
        selectedIssueKey: props.selectedIssueKey ?? null,
      }
    : null;
  const key = descriptor.route.key;
  const { chat, onFileViewChange } = props;
  useGoneOnUnmount(props.onGone);
  const front = props.front ?? descriptor;
  const frontKey = front.route.key;
  const removalPrevented = (preventedRoutes[key] ?? preventedRoutes[frontKey])?.preventRemove;
  const emitTransition = (type: "transitionStart" | "transitionEnd", closing: boolean) =>
    props.navigation.emit({ type, target: frontKey, data: { closing } });
  const content = (
    <SharedThreadScreenContext
      value={chat ? { store: chat.store, publishes: props.publishesChat === true } : null}
    >
      <ThreadFileViewContext
        value={
          props.fileView && onFileViewChange
            ? {
                view: props.fileView,
                setView: (view) => onFileViewChange(key, view),
                leaving: props.fileLeaving === true,
              }
            : null
        }
      >
        {/* The Settings slot swaps pages here; its column keeps its measured insets. */}
        <Fragment key={key}>{descriptor.render()}</Fragment>
      </ThreadFileViewContext>
    </SharedThreadScreenContext>
  );
  return (
    <Stack.Screen
      screenKey={props.screenKey ?? key}
      activityMode={props.attached === false ? "detached" : "attached"}
      animatesPush={props.animatesPush}
      preventNativeDismiss={removalPrevented || options.gestureEnabled === false}
      onNativeDismissPrevented={() => {
        if (removalPrevented) front.navigation.goBack();
      }}
      onDismiss={() => {
        props.onGone?.();
        props.onDismiss(key, false);
      }}
      onNativeDismiss={() => {
        props.onGone?.();
        props.onDismiss(key, true);
      }}
      onWillAppear={() => {
        props.onWillAppear?.();
        props.onAppearance("willAppear", key);
        emitTransition("transitionStart", false);
      }}
      onDidAppear={() => {
        setPresented(true);
        props.onAppearance("didAppear", key);
        emitTransition("transitionEnd", false);
      }}
      onWillDisappear={() => {
        setPresented(false);
        props.onAppearance("willDisappear", key);
        emitTransition("transitionStart", true);
      }}
      onDidDisappear={() => {
        props.onGone?.();
        props.onAppearance("didDisappear", key);
        emitTransition("transitionEnd", true);
      }}
    >
      <PaneContext value={sidebar ? "sidebar" : "content"}>
        <NavigationContext value={descriptor.navigation}>
          <NavigationRouteContext value={descriptor.route}>
            <V5StackHeader
              options={options}
              canGoBack={!props.primary}
              column={props.primary ? "primary" : "detail"}
            />
            <ColumnContent
              primary={sidebar}
              column={props.primary ? "primary" : undefined}
              insetHorizontally={
                (options as AppNativeStackNavigationOptions).nativeContentInsetHorizontally
              }
            >
              <NativePrimaryColumnContext value={primaryColumn}>
                {chat?.key === key ? (
                  <>
                    <ChatScreen
                      chatKey={key}
                      front={front}
                      store={chat.store}
                      screenLayout={props.screenLayout}
                    />
                    {/* The route itself draws only what goes over the chat. */}
                    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
                      {content}
                    </View>
                  </>
                ) : (
                  content
                )}
              </NativePrimaryColumnContext>
            </ColumnContent>
            {props.footer}
          </NavigationRouteContext>
        </NavigationContext>
      </PaneContext>
    </Stack.Screen>
  );
}

function EmptyDetailHeader() {
  const sidebarItem = useWorkspaceSidebarHeaderItem();
  return (
    <V5StackHeader
      options={{
        headerShown: true,
        title: "",
        unstable_headerLeftItems: () => (sidebarItem ? [sidebarItem] : []),
      }}
      canGoBack={false}
      column="detail"
    />
  );
}

function WorkspaceColumns(
  props: ViewProps & {
    readonly primary: Route;
    readonly detail: Route[];
    readonly screenLayout: ScreenLayout;
  },
) {
  const gt = useGT();
  const {
    layout,
    setPrimarySidebarVisible,
    toggleAuxiliaryPane,
    startNewTask,
    openWorkspaceTab,
    nativeInspectorWidth,
    setNativeInspectorWidth,
  } = useAdaptiveWorkspaceLayout();
  const { panes, sidebarByOrientation, fileInspector } = useWorkspacePaneState();
  const deviceType = useDeviceType();
  const inspectorWidth = nativeInspectorWidth;
  const resizeStartWidth = useRef(inspectorWidth);
  const settingsDetailIn = (detail: readonly Route[]) =>
    layout.usesSplitView && detail[0] && isSettingsRoute(detail[0].name) ? detail[0] : undefined;
  const [fileViews, setFileViews] = useState<ReadonlyMap<string, FileLayout>>(new Map());
  const fileViewOf = (key: string) => fileViews.get(key) ?? "chat";
  const changeFileView = (key: string, view: FileLayout) =>
    setFileViews((current) => {
      const live = new Set(props.detail.map((route) => route.key));
      return new Map([...current].filter(([file]) => live.has(file))).set(key, view);
    });
  // Without an inspector column a file is a page of its own.
  const besideChat = filesBesideChat(
    fileInspector.supported ? props.detail : [],
    (file) => fileViewOf(file) === "chat",
  );
  const screenKeyOf = (route: Route) =>
    settingsDetailIn(props.detail)?.key === route.key ? SETTINGS_DETAIL_SCREEN : route.key;
  const stack = useNativeStackScreens(
    props.detail.length === 0 && layout.usesSplitView
      ? [EMPTY_DETAIL_SCREEN]
      : props.detail.filter((route) => !besideChat.has(route.key)).map(screenKeyOf),
  );
  // Folding moves a file from beside its chat onto it, where it was already open.
  const [folded, setFolded] = useState({
    columns: fileInspector.supported,
    files: new Set<string>(),
  });
  if (folded.columns !== fileInspector.supported)
    setFolded({
      columns: fileInspector.supported,
      files: fileInspector.supported
        ? new Set()
        : new Set(props.detail.filter((r) => r.name === "ThreadFile").map((r) => r.key)),
    });
  // Split screens must remain mounted while UIKit animates a detached route away.
  const [screens, setScreens] = useState(() => ({
    routes: props.detail,
    chats: chatStores(props.detail),
    descriptors: props.descriptors,
    observedRoutes: props.detail,
    observedDescriptors: props.descriptors,
    completed: new Set<string>(),
  }));
  if (
    screens.observedRoutes !== props.detail ||
    screens.observedDescriptors !== props.descriptors
  ) {
    const active = new Set(props.detail.map((route) => route.key));
    const settingsSlot = settingsDetailIn(props.detail);
    const routes = reconcileStackScreens(screens.routes, props.detail, screens.completed).filter(
      (route) =>
        active.has(route.key) ||
        // The slot's native screen stays; the pages it showed, and any above them, just go.
        (!(settingsSlot && isSettingsRoute(route.name)) &&
          // UIKit reports no dismissal for a route off the native stack, like a file beside its chat.
          (stack.attached.includes(route.key) || stack.onScreen.has(route.key))),
    );
    const retained = new Set(routes.map((route) => route.key));
    setScreens({
      routes,
      chats: chatStores(routes, screens.chats),
      descriptors: Object.fromEntries(
        Object.entries({ ...screens.descriptors, ...props.descriptors }).filter(([key]) =>
          retained.has(key),
        ),
      ),
      observedRoutes: props.detail,
      observedDescriptors: props.descriptors,
      completed: new Set([...screens.completed].filter((key) => active.has(key))),
    });
  }

  const workspaceTabs = useWorkspaceTabs();
  const selectedTab = workspaceTabs?.state.selectedTab;
  const settingsOpen = workspaceTabs?.settingsOpen ?? false;
  const openNewTask = startNewTask;
  // The cover detail rail needs room for thread tools above the fixed tabs.
  const compose = useWorkspaceCompose();
  // Pages a hidden tab opens as it's shown belong to the tab, so they appear in place.
  const slot = use(NativeWorkspaceTabActivityContext);
  const headerOnly = slot?.headerOnly === true;
  const [shownPages, setShownPages] = useState({ headerOnly, keys: new Set<string>() });
  if (shownPages.headerOnly !== headerOnly)
    setShownPages({
      headerOnly,
      keys: headerOnly ? new Set() : new Set(props.detail.map((route) => route.key)),
    });
  const inspector = use(NativeWorkspaceInspectorContext);
  // UIKit turns a visible inspector into a sheet on collapse. A retained tab would
  // present its own empty sheet over the active tab when the column content moves.
  const showInspector = slot?.active !== false && inspector.visible;
  const hideInspector = () => {
    if (showInspector && slot?.isActive() !== false) toggleAuxiliaryPane();
  };
  const activeDetailKey = props.detail.at(-1)?.key;
  const compactColumn = activeDetailKey ? "secondary" : "primary";
  const hostRef = useRef<SplitHostCommands>(null);
  const { followAppearance, onCollapse, onExpand } = useCollapsedSplitColumn({
    hostRef,
    usesSplitView: layout.usesSplitView,
    compactColumn,
    primaryKey: props.primary.key,
    navigation: props.navigation,
  });
  const threadParams = props.detail.findLast((route) => route.name === "Thread")?.params;
  const pullRequestParams = props.detail.findLast(isPullRequestRoute)?.params;
  const selectedPullRequestKey =
    pullRequestParams &&
    "environmentId" in pullRequestParams &&
    "host" in pullRequestParams &&
    "repository" in pullRequestParams &&
    "number" in pullRequestParams &&
    typeof pullRequestParams.environmentId === "string" &&
    typeof pullRequestParams.host === "string" &&
    typeof pullRequestParams.repository === "string" &&
    typeof pullRequestParams.number === "number"
      ? `${pullRequestParams.environmentId}:${pullRequestParams.host}:${pullRequestParams.repository}:${pullRequestParams.number}`
      : null;
  const selectedIssueKey = selectedIssueKeyOf(props.detail.findLast(isIssueRoute)?.params);
  const selectedThreadKey =
    threadParams &&
    "environmentId" in threadParams &&
    "threadId" in threadParams &&
    typeof threadParams.environmentId === "string" &&
    typeof threadParams.threadId === "string"
      ? scopedThreadKey(
          EnvironmentId.make(threadParams.environmentId),
          ThreadId.make(threadParams.threadId),
        )
      : null;
  const handleNativeDismiss = (key: string, native: boolean) => {
    // An expanded file that went back beside its chat is still open.
    if (!native && props.detail.some((route) => route.key === key)) return;
    setScreens((current) => ({
      ...current,
      routes: current.routes.filter((route) => route.key !== key),
      completed: new Set([...current.completed, key]),
    }));
    if (native) {
      const state = props.navigation.getState();
      const action = nativeWorkspacePopAction(state, key);
      if (action) props.navigation.dispatch(action);
    }
  };

  const primary = props.descriptors[props.primary.key];
  if (!primary) return null;
  const primaryColumnWidth = nativeSidebarColumnWidth(layout);
  return (
    <Split.Host
      ref={hostRef}
      testID="adaptive-workspace-layout"
      preferredSplitBehavior={
        !sidebarByOrientation && layout.variant === "medium" ? "overlay" : "tile"
      }
      portraitPreferredSplitBehavior={sidebarByOrientation ? "overlay" : undefined}
      portraitPreferredDisplayMode={
        sidebarByOrientation ? sidebarDisplayMode(sidebarByOrientation.portrait, true) : undefined
      }
      primaryBackgroundStyle={deviceType === "pad" ? "none" : "default"}
      topColumnForCollapsing={compactColumn}
      onCollapse={onCollapse}
      onExpand={() => {
        onExpand();
        // Native callbacks can outlive the render that created them, so decide from the live
        // router state. An expanded split has columns, so its tab gets a page beside the list.
        const live = props.navigation.getState();
        const { workspace } = workspaceRoutesOf(live.routes.slice(0, live.index + 1));
        if (workspace.some((route) => route.name !== "Home" && route.name !== "Settings")) return;
        const tab = workspace.some((route) => route.name === "Settings")
          ? "settings"
          : NAVIGATION_TAB_ORDER.find((candidate) => workspaceTabs?.isTabActive(candidate));
        openWorkspaceTab(tab ?? "threads", { columns: true, keepPages: true });
      }}
      preferredDisplayMode={
        sidebarByOrientation
          ? sidebarDisplayMode(sidebarByOrientation.landscape, false)
          : sidebarDisplayMode(
              // UIKit applies the mode as a collapsed split expands, before the new width reaches
              // JS, so a collapsed split already carries the sidebar the expanded one will show.
              (layout.usesSplitView
                ? panes.primarySidebarVisible
                : panes.primarySidebarWhenExpanded) ||
                (!layout.usesSplitView && !activeDetailKey),
              layout.variant === "medium",
            )
      }
      onDisplayModeWillChange={({ nativeEvent }) => {
        if (layout.variant !== "medium") return;
        if (nativeEvent.nextDisplayMode === "oneOverSecondary") setPrimarySidebarVisible(true);
        else if (nativeEvent.nextDisplayMode === "secondaryOnly") setPrimarySidebarVisible(false);
      }}
      displayModeButtonVisibility="never"
      presentsWithGesture
      showInspector={showInspector}
      onInspectorHide={hideInspector}
      columnMetrics={{
        minimumPrimaryColumnWidth: layout.variant === "medium" ? primaryColumnWidth : 280,
        maximumPrimaryColumnWidth:
          layout.variant === "medium" ? primaryColumnWidth : Math.max(380, primaryColumnWidth),
        preferredPrimaryColumnWidthOrFraction: primaryColumnWidth,
        minimumSecondaryColumnWidth: INSPECTOR_MIN_MAIN_WIDTH,
        // UIKit can retain its automatic width despite a new preference; constrain both edges.
        minimumInspectorColumnWidth: inspectorWidth,
        maximumInspectorColumnWidth: inspectorWidth,
        preferredInspectorColumnWidthOrFraction: inspectorWidth,
      }}
    >
      <Split.Column>
        <Stack.Host>
          <ColumnScreen
            descriptor={primary}
            primary
            footer={deviceType === "pad" ? <WorkspaceTabDock placement="column" /> : undefined}
            selectedThreadKey={selectedThreadKey}
            selectedPullRequestKey={selectedPullRequestKey}
            selectedIssueKey={selectedIssueKey}
            onDismiss={handleNativeDismiss}
            onAppearance={followAppearance}
            navigation={props.navigation}
          />
        </Stack.Host>
      </Split.Column>
      <Split.Column>
        <Stack.Host>
          <Stack.Screen
            screenKey={EMPTY_DETAIL_SCREEN}
            activityMode={stack.attached.includes(EMPTY_DETAIL_SCREEN) ? "attached" : "detached"}
            onWillAppear={() => stack.onWillAppear(EMPTY_DETAIL_SCREEN)}
            onDidDisappear={() => stack.onGone(EMPTY_DETAIL_SCREEN)}
            onDismiss={() => stack.onGone(EMPTY_DETAIL_SCREEN)}
          >
            <PaneContext value="content">
              <EmptyDetailHeader />
            </PaneContext>
            <ColumnContent column="empty-detail">
              <WorkspaceEmptyDetail
                tab={settingsOpen ? "settings" : selectedTab}
                onStartNewTask={
                  // The Duo's sidebar carries compose; iPad also offers the empty-state action.
                  deviceType === "duo-unfolded" && compose ? undefined : openNewTask
                }
              />
            </ColumnContent>
          </Stack.Screen>
          {screens.routes.map((route) => {
            const descriptor = props.descriptors[route.key] ?? screens.descriptors[route.key];
            const screenKey = screenKeyOf(route);
            const chatKey = besideChat.get(route.key) ?? route.key;
            const chatStore = screens.chats.get(chatKey);
            const frontKey = [...besideChat].findLast(([, chat]) => chat === chatKey)?.[0];
            return descriptor ? (
              <ColumnScreen
                key={screenKey}
                screenKey={screenKey}
                descriptor={descriptor}
                front={
                  frontKey !== undefined && chatKey === route.key
                    ? props.descriptors[frontKey]
                    : undefined
                }
                chat={chatStore && { key: chatKey, store: chatStore }}
                publishesChat={route.key === (frontKey ?? chatKey)}
                fileView={route.name === "ThreadFile" ? fileViewOf(route.key) : undefined}
                onFileViewChange={changeFileView}
                fileLeaving={besideChat.has(route.key) && stack.onScreen.has(screenKey)}
                screenLayout={props.screenLayout}
                attached={stack.attached.includes(screenKey)}
                onWillAppear={() => stack.onWillAppear(screenKey)}
                onGone={() => stack.onGone(screenKey)}
                animatesPush={!shownPages.keys.has(route.key) && !folded.files.has(route.key)}
                onDismiss={handleNativeDismiss}
                onAppearance={followAppearance}
                navigation={props.navigation}
              />
            ) : null;
          })}
        </Stack.Host>
      </Split.Column>
      <InspectorColumnScreens
        content={inspector.content}
        onClose={hideInspector}
        overlay={
          showInspector ? (
            <GestureHandlerRootView
              style={[StyleSheet.absoluteFill, { zIndex: 100 }]}
              pointerEvents="box-none"
              collapsable={false}
            >
              <SafeAreaView style={{ flex: 1 }} edges={["left", "right"]} pointerEvents="box-none">
                <View className="flex-1" pointerEvents="box-none">
                  <View
                    className="absolute inset-y-0 left-0 w-[22px] flex-row"
                    pointerEvents="box-none"
                  >
                    <WorkspacePaneDivider
                      accessibilityLabel={gt`Resize inspector`}
                      currentWidth={inspectorWidth}
                      resizeDirection={-1}
                      onResizeStart={() => {
                        resizeStartWidth.current = inspectorWidth;
                      }}
                      onResizeBy={(delta) =>
                        setNativeInspectorWidth(resizeStartWidth.current + delta)
                      }
                    />
                  </View>
                </View>
              </SafeAreaView>
            </GestureHandlerRootView>
          ) : null
        }
      />
    </Split.Host>
  );
}

function WorkspaceStackView(
  props: ViewProps & { readonly nativeColumns: boolean; readonly screenLayout: ScreenLayout },
) {
  const { layout } = useAdaptiveWorkspaceLayout();
  const deviceType = useDeviceType();
  const workspace = useWorkspaceTabs()!;
  // Native dismiss commits the route pop after the transition. Restore the dock
  // when the primary screen starts appearing, including interactive back gestures.
  const [primaryVisible, setPrimaryVisible] = useState(false);
  const metrics = useNativeLayoutMetrics();
  const projection = projectWorkspaceStack(props.state, (route) => {
    return isPresentedRoute(props.descriptors[route.key]?.options);
  });
  // The root's willDisappear reaches JS frames into the push, so hide the dock in the commit that
  // pushes; the native events still own every later change, including back gestures.
  const topDetailKey = projection.detail.at(-1)?.key;
  const [pushedDetailKey, setPushedDetailKey] = useState(topDetailKey);
  if (pushedDetailKey !== topDetailKey) {
    setPushedDetailKey(topDetailKey);
    if (topDetailKey !== undefined && primaryVisible) setPrimaryVisible(false);
  }
  // Detail-only histories must stay single-stack: placeholder descriptors cannot own sidebar actions or setOptions.
  const primaryRoute = projection.primary;
  if (!primaryRoute) return <V5StackView {...props} />;
  const primaryDescriptor = props.descriptors[primaryRoute.key]!;
  const descriptors = props.descriptors;
  const baseRoute = { key: `${props.state.key}:workspace`, name: "Workspace" };
  const visibleRoute = projection.detail.at(-1) ?? primaryRoute;
  const workspacePage = !workspaceUsesColumns(workspace.state.selectedTab, workspace.settingsOpen);
  const baseDescriptor: Descriptor = {
    ...primaryDescriptor,
    navigation: props.descriptors[visibleRoute.key]!.navigation,
    // Identify the real visible route under the stable envelope key, or useIsFocused closes media viewers.
    route: visibleRoute,
    // iOS takes the status bar style from this envelope screen, not from the screens inside the tabs.
    options: { headerShown: false, statusBarStyle: primaryDescriptor.options.statusBarStyle },
    render: () => (
      <WorkspaceVisibleRouteContext value={visibleRoute.key}>
        <WorkspaceNativeTabs
          tabsInSidebarColumn={props.nativeColumns && !workspacePage && deviceType === "pad"}
          hidden={
            projection.detail.length > 0 &&
            !primaryVisible &&
            !layout.usesSplitView &&
            (metrics?.verticalBarEdge ?? "none") === "none"
          }
        >
          {(slotWorkspace, headerOnly) => {
            // A tab not shown yet renders the page opening it shows, under the key it opens with,
            // so that page is already on screen in the tab when it's selected.
            const tab = slotWorkspace.settingsOpen ? "settings" : slotWorkspace.state.selectedTab;
            const page = headerOnly
              ? (workspaceTabPage(props.state, tab, currentWorkspaceSelections(), {
                  columns: workspaceTabColumns(Platform.OS, tab, layout.usesSplitView),
                  check: workspaceSelectionCheck,
                  seedPullRequest: withKnownPullRequestSummary,
                }) as Route | undefined)
              : undefined;
            const detail = headerOnly ? (page ? [page] : []) : projection.detail;
            const slotDescriptors =
              page && !descriptors[page.key]
                ? { ...descriptors, [page.key]: props.describe(page, true) }
                : descriptors;
            return props.nativeColumns &&
              workspaceUsesColumns(slotWorkspace.state.selectedTab, slotWorkspace.settingsOpen) ? (
              <NativeDetailRootKeyContext value={detail[0]?.key ?? null}>
                <WorkspaceColumns
                  {...props}
                  descriptors={slotDescriptors}
                  primary={primaryRoute}
                  detail={detail}
                />
              </NativeDetailRootKeyContext>
            ) : (
              <V5CardStackView
                {...props}
                onRootVisibilityChange={setPrimaryVisible}
                onNativePopChange={setNativelyPoppingWorkspaceRoute}
                descriptors={slotDescriptors}
                state={{
                  ...props.state,
                  routes: [primaryRoute, ...detail],
                  index: detail.length,
                  preloadedRoutes: [],
                }}
              />
            );
          }}
        </WorkspaceNativeTabs>
      </WorkspaceVisibleRouteContext>
    ),
  };
  const overlays = partitionStackPresentations(projection.overlays, (route) => {
    return isPresentedRoute(props.descriptors[route.key]?.options);
  });
  const routes = [baseRoute, ...overlays.map((group) => group[0]!)];
  return (
    <NativeStackView
      presentationEnvelope
      {...props}
      state={{ ...props.state, routes, index: routes.length - 1, preloadedRoutes: [] }}
      descriptors={{
        ...Object.fromEntries(
          overlays.map((group) => {
            const route = group[0]!;
            const descriptor = props.descriptors[route.key]!;
            const visibleRoute = group.at(-1)!;
            return [
              route.key,
              {
                ...descriptor,
                navigation: props.descriptors[visibleRoute.key]!.navigation,
                route: visibleRoute,
                options: modalEnvelopeOptions(descriptor.options),
                // Before iOS 26 the JS columns wrap this whole navigator in the content pane.
                render: () => (
                  <PaneContext value={null}>
                    <V5CardStackView
                      {...props}
                      state={{
                        ...props.state,
                        routes: group,
                        index: group.length - 1,
                        preloadedRoutes: [],
                      }}
                    />
                  </PaneContext>
                ),
              },
            ];
          }),
        ),
        [baseRoute.key]: baseDescriptor,
      }}
    />
  );
}

function WorkspaceStackNavigator({
  id,
  initialRouteName,
  UNSTABLE_routeNamesChangeBehavior,
  children,
  layout,
  screenListeners,
  screenOptions,
  screenLayout,
  UNSTABLE_router,
  ...rest
}: NativeStackNavigatorProps) {
  const usesNativeWorkspaceColumns = useNativeWorkspaceColumnsSupported();
  const nativeWorkspaceColumnsReady = useNativeWorkspaceColumnsReady();
  const { state, describe, descriptors, navigation, NavigationContent } = useNavigationBuilder<
    StackNavigationState<ParamListBase>,
    StackRouterOptions,
    StackActionHelpers<ParamListBase>,
    NativeStackNavigationOptions,
    NativeStackNavigationEventMap
  >(StackRouter, {
    id,
    initialRouteName,
    UNSTABLE_routeNamesChangeBehavior,
    children,
    layout,
    screenListeners,
    screenOptions,
    screenLayout,
    UNSTABLE_router,
  });
  if (!nativeWorkspaceColumnsReady) return null;
  const settingsOpen = settingsOpenIn(
    state.routes.slice(0, state.index + 1).filter((route) => {
      return !isPresentedRoute(descriptors[route.key]?.options);
    }),
  );
  return (
    <NativeWorkspaceModeContext value={usesNativeWorkspaceColumns}>
      <NavigationContent>
        <WorkspaceTabsProvider
          settingsOpen={settingsOpen}
          activeRouteName={state.routes[state.index]?.name}
        >
          <WorkspaceStackView
            nativeColumns={usesNativeWorkspaceColumns}
            screenLayout={screenLayout}
            {...rest}
            state={state}
            describe={describe}
            descriptors={descriptors}
            navigation={navigation}
          />
        </WorkspaceTabsProvider>
      </NavigationContent>
    </NativeWorkspaceModeContext>
  );
}

type WorkspaceTypeBag<
  ParamList extends ParamListBase,
  NavigatorID extends string | undefined,
> = Omit<NativeStackTypeBag<ParamList, NavigatorID>, "Navigator"> & {
  Navigator: typeof WorkspaceStackNavigator;
};

export function createWorkspaceStackNavigator<
  const ParamList extends ParamListBase,
  const NavigatorID extends string | undefined = string | undefined,
  const TypeBag extends NavigatorTypeBagBase = WorkspaceTypeBag<ParamList, NavigatorID>,
  const Config extends StaticConfig<TypeBag> = StaticConfig<TypeBag>,
>(config?: Config): TypedNavigator<TypeBag, Config> {
  return createNavigatorFactory(WorkspaceStackNavigator)(config);
}

function sidebarDisplayMode(visible: boolean, overlay: boolean) {
  if (!visible) return "secondaryOnly";
  return overlay ? "oneOverSecondary" : "oneBesideSecondary";
}
