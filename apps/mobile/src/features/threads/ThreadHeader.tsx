import { useGT, useMessages } from "gt-react-native";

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
  readonly inspectorMode: ThreadInspectorMode | null;
  readonly onOpenFilesInspector: () => void;
  readonly onOpenDetails?: () => void;
  readonly onOpenTurns?: () => void;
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
  const filesVisible =
    (props.inspectorMode === "files" || props.inspectorMode === "route") &&
    panes.auxiliaryPaneVisible;
  const detailsVisible = props.inspectorMode === "details" && panes.auxiliaryPaneVisible;
  const actions: AppBarAction[] = props.hasThreadCwd
    ? [
        {
          accessibilityLabel: filesVisible ? gt("Close files") : gt("Open files"),
          icon: "folder",
          selected: filesVisible,
          disabled: !props.gitControls.canOpenFiles,
          separateBackground: false,
          onPress: filesVisible ? toggleAuxiliaryPane : props.onOpenFilesInspector,
        },
      ]
    : [];
  let menus = [gitMenu, terminalMenu].filter((menu): menu is AppBarMenu => menu !== null);
  if (props.onOpenDetails) {
    const label = detailsVisible ? gt("Close thread details") : gt("Thread details");
    const onPress = detailsVisible ? toggleAuxiliaryPane : props.onOpenDetails;
    if (layout.usesSplitView || (nativeColumns && isDuoDevice(deviceType))) {
      if (props.onOpenTurns) {
        actions.push({
          accessibilityLabel: gt("Turns", { $context: "conversation turn navigation" }),
          icon: "text.bubble",
          separateBackground: false,
          onPress: props.onOpenTurns,
        });
      }
      actions.push({
        accessibilityLabel: label,
        icon: "info.circle",
        selected: detailsVisible,
        separateBackground: false,
        onPress,
      });
    } else {
      menus = [
        {
          title: gt("More actions"),
          icon: "ellipsis",
          separateBackground: false,
          items: [
            ...(props.onOpenTurns
              ? [
                  {
                    id: "thread-turns",
                    title: gt("Turns", { $context: "conversation turn navigation" }),
                    icon: "text.bubble" as const,
                    onPress: props.onOpenTurns,
                  },
                ]
              : []),
            { id: "thread-details", title: label, icon: "info.circle", onPress },
            ...menus.map((menu) => ({
              id: menu.title,
              title: menu.title,
              icon: typeof menu.icon === "string" ? menu.icon : menu.icon.ios,
              items: menu.items,
            })),
          ],
        },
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
        props.onReturnToThread
          ? {
              accessibilityLabel: gt("Return to chat"),
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={actions}
      menus={menus}
      hideBottomBorder
    />
  );
}
