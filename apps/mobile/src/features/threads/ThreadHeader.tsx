import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { View } from "react-native";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  threadTitleSnoozes,
  threadTitleActions,
  threadTitleDeadline,
} from "@t3tools/client-runtime/state/thread-list";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentScopeDenied,
} from "../../state/session";
import { useNowAfter } from "../../lib/clock";
import { useThreadListActions } from "../home/useThreadListActions";
import { CustomSnoozeSheet } from "./CustomSnoozeSheet";
import { useThreadListNow } from "./use-thread-list-now";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { isDuoDevice } from "../../lib/device-type";
import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import { useDeviceType, useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

export function ThreadHeader(props: {
  readonly thread?: EnvironmentThreadShell;
  readonly title: string;
  readonly subtitle: string;
  readonly subtitleAccent?: boolean;
  readonly gitControls: ThreadGitControlsProps;
  readonly activityMenu?: AppBarMenu | null;
  readonly onReturnToThread?: () => void;
  readonly draft?: boolean;
  readonly hasThreadCwd: boolean;
  readonly cwd: string | null;
  readonly inspectorActions?: ReadonlyArray<AppBarAction>;
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  readonly onOpenDetails?: () => void;
  readonly onOpenTurns?: () => void;
  readonly sideChats?: {
    readonly subtitle: string;
    readonly hasBadge: boolean;
    readonly onPress: () => void;
  };
}) {
  const gt = useGT();
  const m = useMessages();
  const goBack = useWorkspaceBackNavigation();
  const { layout, toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const { panes } = useWorkspacePaneState();
  const nativeColumns = useNativeWorkspaceColumnsSupported();
  const deviceType = useDeviceType();
  const verticalBar = (useNativeLayoutMetrics()?.verticalBarEdge ?? "none") !== "none";
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const denied = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const thread = !denied && serverConfig ? props.thread : undefined;
  const triage = useThreadListActions();
  const [customFor, setCustomFor] = useState<string | null>(null);
  const listNow = useThreadListNow(thread ? [thread] : []);
  const gateNow = useNowAfter(threadTitleDeadline(thread ?? null));
  const now = new Date(Math.max(Date.parse(listNow), gateNow)).toISOString();
  const menu = thread && threadTitleActions(thread, now);
  const snoozeKey = thread && menu?.snooze ? `${environmentId}:${thread.id}` : null;
  if (customFor !== null && customFor !== snoozeKey) setCustomFor(null);
  const titleMenu: AppBarMenuItem[] = [];
  if (thread && menu && serverConfig) {
    const pin = menu.pin;
    titleMenu.push({
      id: pin,
      ...(pin === "pinThread"
        ? { title: gt({ context: "verb, thread action" })`Pin`, icon: "pin" }
        : { title: gt({ context: "verb, thread action" })`Unpin`, icon: "pin.slash" }),
      onPress: () => void triage[pin](thread),
    });
    if (snoozeKey) {
      const date = new Date(now);
      const choices = threadTitleSnoozes(date, serverConfig.settings.snoozePresets, m);
      titleMenu.push({
        id: `${snoozeKey}:${date.toDateString()}`,
        title: gt`Snooze until`,
        icon: "clock",
        items: [
          ...choices.map(({ pick, ...item }) => ({
            ...item,
            onPress: () => {
              const until = pick();
              if (until) void triage.snoozeThread(thread, until);
              else
                Dialog.alert(
                  gt`Could not snooze thread`,
                  gt`That snooze time has passed. Choose another time.`,
                );
            },
          })),
          {
            id: "custom",
            title: gt({ context: "custom snooze time" })`Custom…`,
            onPress: () => setCustomFor(snoozeKey),
          },
        ],
      });
    }
    const id = menu.primary;
    const action =
      id === "unsnoozeThread"
        ? { title: gt`Wake thread`, icon: "clock" }
        : id === "unsettleThread"
          ? {
              title: gt({ context: "verb, thread action" })`Un-settle`,
              icon: "arrow.uturn.backward",
            }
          : { title: gt({ context: "verb, thread action" })`Settle`, icon: "checkmark" };
    titleMenu.push({ id, ...action, onPress: () => void triage[id](thread) });
  }
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible =
    (props.inspectorMode === "files" || props.inspectorMode === "route") &&
    panes.auxiliaryPaneVisible;
  const inspectorActions =
    props.inspectorMode === "route" && filesVisible ? props.inspectorActions : undefined;
  const detailsVisible = props.inspectorMode === "details" && panes.auxiliaryPaneVisible;
  const hidesTools = filesVisible || (detailsVisible && verticalBar);
  const actions: AppBarAction[] = props.hasThreadCwd
    ? [
        {
          accessibilityLabel: gt`Open files`,
          icon: "folder",
          disabled: !props.gitControls.canOpenFiles,
          separateBackground: false,
          onPress: props.onOpenFilesInspector,
        },
      ]
    : [];
  if (props.cwd && serverConfig?.availableEditors.includes("devin")) {
    actions.push({
      accessibilityLabel: gt`Open in ${{ editor: "Devin" }}`,
      icon: "desktopcomputer",
      subtitle: serverConfig.environment.label,
      overflowOnly: true,
      disabled: !canOperate,
      onPress: async () => {
        if (!props.cwd || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
          return;
        const result = await openInEditor({
          environmentId,
          input: { cwd: props.cwd, editor: "devin" },
        });
        if (AsyncResult.isFailure(result)) {
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, atomCommandFailureMessage(result, m));
        }
      },
    });
  }
  const threadMenu =
    gitMenu && props.activityMenu
      ? { ...gitMenu, items: [...props.activityMenu.items, ...gitMenu.items] }
      : (gitMenu ?? props.activityMenu);
  let menus = [threadMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu != null);
  if (props.onOpenDetails) {
    const label = detailsVisible ? gt`Close thread details` : gt`Thread details`;
    const onPress = detailsVisible ? toggleAuxiliaryPane : props.onOpenDetails;
    const threadActions: AppBarAction[] = [];
    if (props.onOpenTurns) {
      threadActions.push({
        accessibilityLabel: gt({ context: "conversation turn navigation" })`Turns`,
        icon: "text.bubble",
        onPress: props.onOpenTurns,
      });
    }
    if (props.sideChats) {
      threadActions.push({
        accessibilityLabel: gt`Side chats`,
        icon: props.sideChats.hasBadge ? "message.badge" : "bubble.left.and.bubble.right",
        subtitle: props.sideChats.subtitle,
        onPress: props.sideChats.onPress,
      });
    }
    threadActions.push({
      accessibilityLabel: label,
      icon: "info.circle",
      selected: detailsVisible,
      onPress,
    });
    // The Duo's AppBar already combines its actions into one More actions menu.
    if ((nativeColumns && isDuoDevice(deviceType)) || (layout.usesSplitView && !props.sideChats)) {
      for (const action of threadActions) {
        actions.push({ ...action, separateBackground: false });
      }
    } else {
      const threadItems = threadActions.map((action) => ({
        id: action.accessibilityLabel,
        title: action.accessibilityLabel,
        icon: typeof action.icon === "string" ? action.icon : action.icon.ios,
        subtitle: action.subtitle,
        onPress: action.onPress,
      }));
      const submenus = layout.usesSplitView
        ? []
        : menus.map((menu) => ({
            id: menu.title,
            title: menu.title,
            icon: typeof menu.icon === "string" ? menu.icon : menu.icon.ios,
            items: menu.items,
          }));
      menus = [
        {
          title: gt`More actions`,
          icon: "ellipsis",
          separateBackground: false,
          items: [...threadItems, ...submenus],
        },
        ...(layout.usesSplitView ? menus : []),
      ];
    }
  }

  const bar = (
    <AppBar
      title={props.title}
      titleMenu={{ items: titleMenu, paneWidth: panes.contentPaneWidth }}
      subtitle={props.subtitle}
      subtitleAccent={props.subtitleAccent}
      onBackToList={goBack}
      backInSplitView={
        props.onReturnToThread && !filesVisible
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      keepTrailingItemsVisible={!!inspectorActions}
      actions={hidesTools ? inspectorActions : actions}
      menus={hidesTools ? undefined : menus}
      moreActionsBadge={
        !hidesTools && props.sideChats?.hasBadge
          ? gt`Side chats, ${{ counts: props.sideChats.subtitle }}`
          : undefined
      }
      hideBottomBorder
    />
  );
  if (!thread || !customFor || customFor !== snoozeKey) return bar;
  return (
    <>
      {bar}
      <View style={{ position: "absolute", top: 0, left: 0, right: 0, height: 1 }}>
        <CustomSnoozeSheet
          onClose={() => setCustomFor(null)}
          onSnooze={(until) => void triage.snoozeThread(thread, until)}
        />
      </View>
    </>
  );
}
