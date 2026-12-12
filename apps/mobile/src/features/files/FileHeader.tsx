import { projectEntryPath } from "@t3tools/client-runtime/project-entry-path";
import { use, useLayoutEffect } from "react";
import { useGT } from "gt-react-native";

import { AppBar } from "../../components/ui/AppBar";
import type { AppBarAction, AppBarConfirm, AppBarMenu } from "../../components/ui/AppBar.types";
import { ScreenHeaderButton } from "../../components/ui/ScreenHeaderButton";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import { useStableCallback } from "../../lib/useStableCallback";
import { InspectorCloseContext } from "../layout/inspector-bar-store";
import type { FileTab } from "./file-viewer-state";
import { basename } from "./filePath";

export interface FileHeaderProps {
  readonly title: string;
  readonly subtitle: string;
  readonly hasFileInspector: boolean;
  readonly canReadFiles: boolean;
  readonly tabs: ReadonlyArray<FileTab>;
  readonly path: string;
  readonly onSelectTab: (path: string) => void;
  readonly onCloseOtherFiles: () => void;
  readonly onBack: () => void;
  readonly onReturnToThread: () => void;
  readonly registerRail?: (actions: ReadonlyArray<AppBarAction> | undefined) => void;
  readonly onOpenPicker?: () => void;
  readonly onExpand?: () => void;
  readonly layout?: "chat" | "expanded" | "fullscreen";
  readonly modeActions?: AppBarMenu["items"];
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
    readonly disabled?: boolean;
    readonly transfer?: boolean;
    readonly destructive?: boolean;
    readonly onPress: () => unknown;
  }>;
}

export function FileHeader(props: FileHeaderProps) {
  const { toggleAuxiliaryPane } = useAdaptiveWorkspaceLayout();
  const gt = useGT();
  const { panes } = useWorkspacePaneState();
  const close = use(InspectorCloseContext);
  const registerRail = close ? props.registerRail : undefined;
  const activeTab = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  const editing = !!props.editor;
  const onOpenPicker = editing ? undefined : props.onOpenPicker;
  const openPicker = useStableCallback(() => onOpenPicker?.());
  const expand = useStableCallback(() => props.onExpand?.());
  const dismiss = useStableCallback(() => {
    if (close) close();
  });
  const pickerLabel = onOpenPicker ? gt`Open files` : undefined;
  const expandLabel = gt`Expand`;
  const closeLabel = gt`Close inspector`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- only the visible tab's inspector can supply actions to the chat column's vertical bar
  useLayoutEffect(() => {
    if (!registerRail || !activeTab) return;
    const actions: AppBarAction[] = [
      {
        accessibilityLabel: expandLabel,
        icon: "arrow.up.left.and.arrow.down.right",
        onPress: expand,
      },
    ];
    if (!editing)
      actions.unshift({ accessibilityLabel: closeLabel, icon: "xmark", onPress: dismiss });
    if (pickerLabel)
      actions.push({ accessibilityLabel: pickerLabel, icon: "folder", onPress: openPicker });
    registerRail(actions);
    return () => registerRail(undefined);
  }, [
    registerRail,
    activeTab,
    editing,
    pickerLabel,
    expandLabel,
    closeLabel,
    openPicker,
    expand,
    dismiss,
  ]);
  const fullscreen = props.layout === "fullscreen";
  const toggleFullscreen = fullscreen
    ? props.onBack
    : props.layout === "expanded"
      ? props.onExpand
      : undefined;
  const leading =
    props.layout === "chat" && props.onExpand && !registerRail
      ? {
          accessibilityLabel: expandLabel,
          icon: "arrow.up.left.and.arrow.down.right",
          onPress: props.onExpand,
        }
      : props.layout === "expanded"
        ? {
            accessibilityLabel: gt`Return to chat`,
            icon: "arrow.down.right.and.arrow.up.left",
            onPress: props.onBack,
          }
        : undefined;
  const showFolder = props.hasFileInspector && props.canReadFiles && !editing;
  const hasFileList = showFolder || !!onOpenPicker;
  const closeOtherFilesItem =
    props.tabs.length > 1
      ? {
          id: "close-others",
          title: gt`Close other files`,
          onPress: props.onCloseOtherFiles,
        }
      : undefined;
  const fileActionGroups = [
    { id: "view-mode", items: editing ? [] : (props.modeActions ?? []) },
    {
      id: "edit-and-view",
      items: props.actions.filter((action) => !action.transfer && !action.destructive),
    },
    { id: "copy-and-share", items: props.actions.filter((action) => action.transfer) },
    {
      id: "close-and-discard",
      items: [
        ...props.actions.filter((action) => action.destructive),
        ...(hasFileList && closeOtherFilesItem ? [closeOtherFilesItem] : []),
      ],
    },
  ].filter(({ items }) => items.length > 0);
  const tabsMenu: AppBarMenu | undefined =
    !props.editor &&
    !hasFileList &&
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
  const menus: AppBarMenu[] = [];
  if (tabsMenu) menus.push(tabsMenu);
  if (fileActionGroups.length) {
    menus.push({
      title: gt`File actions`,
      axisBehavior: props.layout ? "horizontalOnly" : undefined,
      icon: "ellipsis",
      separateBackground: false,
      items: fileActionGroups.map((group) => ({ ...group, title: "", inline: true })),
    });
  }
  return (
    <InspectorCloseContext value={registerRail ? false : close}>
      <AppBar
        title={props.title}
        subtitle={props.subtitle}
        leading={leading ? <ScreenHeaderButton {...leading} /> : undefined}
        hideBack={fullscreen}
        onBack={leading || fullscreen ? undefined : (props.editor?.leave ?? props.onBack)}
        onClose={props.editor?.leave}
        closeBesideConfirm
        closeAccessibilityLabel={props.editor?.leaveLabel}
        guardBack={props.editor !== undefined}
        confirm={props.editor?.confirm}
        hideBottomBorder
        keepTrailingItemsVisible
        backInSplitView={
          leading ??
          (!props.editor && props.hasFileInspector
            ? {
                accessibilityLabel: gt`Return to chat`,
                icon: "chevron.left",
                onPress: props.onReturnToThread,
              }
            : undefined)
        }
        trailingEdge={
          toggleFullscreen ? (
            <ScreenHeaderButton
              accessibilityLabel={fullscreen ? gt`Exit full screen` : gt`Maximize content`}
              icon={
                fullscreen
                  ? "arrow.down.right.and.arrow.up.left"
                  : "arrow.up.left.and.arrow.down.right"
              }
              axisBehavior="horizontalOnly"
              onPress={toggleFullscreen}
            />
          ) : undefined
        }
        trailing={
          onOpenPicker && !registerRail ? (
            <ScreenHeaderButton
              accessibilityLabel={gt`Open files`}
              icon="folder"
              onPress={onOpenPicker}
            />
          ) : showFolder && props.layout !== "expanded" ? (
            <ScreenHeaderButton
              accessibilityLabel={panes.auxiliaryPaneVisible ? gt`Close files` : gt`Open files`}
              icon="folder"
              selected={panes.auxiliaryPaneVisible}
              onPress={toggleAuxiliaryPane}
            />
          ) : undefined
        }
        menus={menus}
      />
    </InspectorCloseContext>
  );
}
