import { projectEntryPath } from "@t3tools/client-runtime/project-entry-path";
import { useGT } from "gt-react-native";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarConfirm, AppBarMenu } from "../../components/ui/AppBar.types";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import type { FileTab } from "./file-viewer-state";
import { basename } from "./filePath";

export interface FileHeaderProps {
  readonly title: string;
  readonly subtitle: string;
  readonly activeMode: string;
  readonly hasFileInspector: boolean;
  readonly tabs: ReadonlyArray<FileTab>;
  readonly path: string;
  readonly onSelectTab: (path: string) => void;
  readonly onCloseOtherFiles: () => void;
  readonly onBack: () => void;
  readonly onReturnToThread: () => void;
  readonly editAction?: AppBarAction;
  readonly editor?: {
    readonly confirm: AppBarConfirm;
    readonly leave: () => void;
    readonly leaveLabel: string;
  };
  readonly dirtyPaths: ReadonlySet<string>;
  readonly actions: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly icon: string;
    readonly inline: boolean;
    readonly destructive?: boolean;
    readonly onPress: () => unknown;
  }>;
}

export function FileHeader(props: FileHeaderProps) {
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const gt = useGT();
  const { panes } = useWorkspacePaneState();
  const tabsMenu: AppBarMenu = {
    title: gt`File tabs`,
    icon: "square.on.square",
    separateBackground: false,
    items: [
      ...props.tabs.map(({ path }) => {
        const entry = projectEntryPath(path);
        const separator = Math.max(entry.lastIndexOf("/"), entry.lastIndexOf("\\"));
        return {
          id: `tab:${path}`,
          title: basename(path),
          subtitle: props.dirtyPaths.has(path)
            ? gt`Unsaved changes`
            : separator === -1
              ? "."
              : entry.slice(0, Math.max(1, separator)),
          selected: props.path === path,
          onPress: () => props.onSelectTab(path),
        };
      }),
      ...Array.from(props.dirtyPaths)
        .filter((path) => !props.tabs.some((tab) => tab.path === path))
        .map((path) => ({
          id: "draft:" + path,
          title: basename(path),
          subtitle: gt`Unsaved changes`,
          onPress: () => props.onSelectTab(path),
        })),
      ...(props.tabs.length > 1
        ? [
            {
              id: "close-other-files",
              items: [
                {
                  id: "close-others",
                  title: gt`Close other files`,
                  onPress: props.onCloseOtherFiles,
                },
              ],
              inline: true,
            },
          ]
        : []),
    ],
  };
  const modes = props.actions.filter(({ inline }) => inline);
  return (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      onBack={props.editor?.leave ?? props.onBack}
      onClose={props.editor?.leave}
      closeAccessibilityLabel={props.editor?.leaveLabel}
      guardBack={props.editor !== undefined}
      confirm={props.editor?.confirm}
      hideBottomBorder
      backInSplitView={
        props.hasFileInspector
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      actions={[
        ...(props.editAction ? [props.editAction] : []),
        ...(props.hasFileInspector && props.editor === undefined
          ? [
              {
                accessibilityLabel: panes.auxiliaryPaneVisible
                  ? gt`Hide file navigator`
                  : gt`Show file navigator`,
                icon: "sidebar.right" as const,
                selected: panes.auxiliaryPaneVisible,
                separateBackground: false,
                onPress: toggleAuxiliaryPane,
              },
            ]
          : []),
      ]}
      menus={[
        ...(props.tabs.length > 1 ||
        Array.from(props.dirtyPaths).some((path) => path !== props.path)
          ? [tabsMenu]
          : []),
        {
          title: gt`File actions`,
          icon: "ellipsis",
          separateBackground: false,
          items: [
            ...(modes.length > 0
              ? [
                  {
                    id: "modes",
                    inline: true,
                    items: modes.map((action) => ({
                      ...action,
                      selected: action.id === props.activeMode,
                    })),
                  },
                ]
              : []),
            ...props.actions.filter(({ inline }) => !inline),
          ],
        },
      ]}
    />
  );
}
