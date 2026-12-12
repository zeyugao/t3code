import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, EnvironmentId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import { isDuoDevice } from "../../lib/device-type";
import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import { useDeviceType } from "../../native/native-layout-metrics";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { ThreadInspectorMode } from "./thread-inspector-navigation";
import { useWorkspaceBackNavigation } from "../layout/workspace/useAndroidWorkspaceNavigation";
import { useWorkspaceCompose } from "../layout/workspace/useWorkspaceCompose";
import {
  threadTerminalMenu,
  useThreadGitMenuDefinition,
  type ThreadGitControlsProps,
} from "./ThreadGitControls";

export function ThreadHeader(props: {
  readonly title: string;
  readonly subtitle: string;
  readonly gitControls: ThreadGitControlsProps;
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
  const compose = useWorkspaceCompose();
  const { panes } = useWorkspacePaneState();
  const nativeColumns = useNativeWorkspaceColumnsSupported();
  const deviceType = useDeviceType();
  const gitMenu = useThreadGitMenuDefinition(props.gitControls);
  const terminalMenu = threadTerminalMenu(props.gitControls, m);
  const environmentId = EnvironmentId.make(String(props.gitControls.environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const filesVisible =
    (props.inspectorMode === "files" || props.inspectorMode === "route") &&
    panes.auxiliaryPaneVisible;
  const inspectorActions =
    props.inspectorMode === "route" && filesVisible ? props.inspectorActions : undefined;
  const detailsVisible = props.inspectorMode === "details" && panes.auxiliaryPaneVisible;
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
          Dialog.alert(gt`Open in ${{ editor: "Devin" }}`, String(Cause.squash(result.cause)));
        }
      },
    });
  }
  let menus = [gitMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu !== null);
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

  return (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      onBackToList={goBack}
      onCompose={props.draft ? undefined : compose?.onPress}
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
      actions={filesVisible ? inspectorActions : actions}
      menus={filesVisible ? undefined : menus}
      moreActionsBadge={
        !filesVisible && props.sideChats?.hasBadge
          ? gt`Side chats, ${{ counts: props.sideChats.subtitle }}`
          : undefined
      }
      hideBottomBorder
    />
  );
}
