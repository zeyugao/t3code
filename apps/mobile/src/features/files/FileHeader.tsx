import { projectEntryPath } from "@t3tools/client-runtime/project-entry-path";
import { useGT } from "gt-react-native";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarConfirm, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { ScreenHeaderButton } from "../../components/ui/ScreenHeaderButton";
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
  readonly canReadFiles: boolean;
  readonly tabs: ReadonlyArray<FileTab>;
  readonly path: string;
  readonly onSelectTab: (path: string) => void;
  readonly onCloseOtherFiles: () => void;
  readonly onBack: () => void;
  readonly onReturnToThread: () => void;
  readonly editAction?: Extract<AppBarMenuItem, { readonly onPress: () => void }>;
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
    readonly transfer?: boolean;
    readonly destructive?: boolean;
    readonly onPress: () => unknown;
  }>;
}

export function FileHeader(props: FileHeaderProps) {
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const gt = useGT();
  const { panes } = useWorkspacePaneState();
  const showFolder = props.hasFileInspector && props.canReadFiles && props.editor === undefined;
  const closeOtherFilesItem =
    props.tabs.length > 1
      ? {
          id: "close-others",
          title: gt`Close other files`,
          onPress: props.onCloseOtherFiles,
        }
      : undefined;
  const fileActionGroups = [
    {
      id: "view-mode",
      items: props.actions
        .filter((action) => action.inline)
        .map((action) => ({ ...action, selected: action.id === props.activeMode })),
    },
    {
      id: "edit-and-view",
      items: [
        ...props.actions.filter((action) => action.id === "word-wrap"),
        ...(props.editAction ? [props.editAction] : []),
        ...props.actions.filter(
          (action) =>
            action.id !== "word-wrap" && !action.inline && !action.transfer && !action.destructive,
        ),
      ],
    },
    { id: "copy-and-share", items: props.actions.filter((action) => action.transfer) },
    {
      id: "close-and-discard",
      items: [
        ...props.actions.filter((action) => action.destructive),
        ...(showFolder && closeOtherFilesItem ? [closeOtherFilesItem] : []),
      ],
    },
  ];
  const tabsMenu: AppBarMenu | undefined =
    !showFolder &&
    (closeOtherFilesItem || Array.from(props.dirtyPaths).some((path) => path !== props.path))
      ? {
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
            ...(closeOtherFilesItem ? [closeOtherFilesItem] : []),
          ],
        }
      : undefined;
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
      keepTrailingItemsVisible
      backInSplitView={
        props.hasFileInspector
          ? {
              accessibilityLabel: gt`Return to chat`,
              icon: "chevron.left",
              onPress: props.onReturnToThread,
            }
          : undefined
      }
      trailing={
        showFolder ? (
          <ScreenHeaderButton
            accessibilityLabel={panes.auxiliaryPaneVisible ? gt`Close files` : gt`Open files`}
            icon="folder"
            selected={panes.auxiliaryPaneVisible}
            onPress={toggleAuxiliaryPane}
          />
        ) : undefined
      }
      menus={[
        ...(tabsMenu ? [tabsMenu] : []),
        {
          title: gt`File actions`,
          icon: "ellipsis",
          separateBackground: false,
          items: fileActionGroups
            .filter(({ items }) => items.length > 0)
            .map((group) => ({ ...group, title: "", inline: true })),
        },
      ]}
    />
  );
}
