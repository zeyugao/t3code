import { resolveFilesystemReadAccess } from "@t3tools/client-runtime/state/filesystem";
import { projectEntryPath, projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { environmentSession } from "../../state/session";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AppBar } from "../../components/ui/AppBar";
import { useGT, useMessages } from "gt-react-native";
import { use } from "react";
import { SheetPane } from "../../components/ui/SheetPane";

import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentConnection } from "../../state/presentation";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { FileTreeBrowser } from "./FileTreeBrowser";
import { FilePicker } from "./FilePicker";
import { useFileTreeEntries } from "./useFileTreeEntries";
import { preloadWorkspaceFileContents } from "./preload-workspace-file";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { closeFileTab, useOpenFiles } from "./file-viewer-store";
import type { ViewerScope } from "./file-viewer-state";
import { useWorkspaceFileDraftsMenu } from "./use-workspace-file-drafts-menu";
import { useFileListActions } from "./use-file-list-actions";

export function ThreadFileNavigatorPane(props: {
  readonly cwd: string;
  readonly environmentId: EnvironmentId;
  readonly projectName: string;
  readonly selectedPath?: string | null;
  readonly workspaceDrafts?: { readonly cwd: string; readonly open: (path: string) => void };
  readonly viewerScope?: ViewerScope;
  readonly composerDraftKey?: string | null;
  readonly onSelectFile: (path: string) => void;
  /** Opened files and drafts, by their panel path rather than their tree path. */
  readonly onSelectOpenFile: (path: string) => void;
  readonly displayedFile?: { readonly path: string; readonly close: () => void };
}) {
  const gt = useGT();
  const viewerKey = JSON.stringify([props.environmentId, props.cwd, props.viewerScope?.key]);
  const closeInspectorSheet = use(InspectorSheetContext);
  const files = useOpenFiles(props.viewerScope ?? null);
  const { activePath } = files;
  const selectedPath =
    props.selectedPath !== undefined
      ? props.selectedPath
      : activePath === null
        ? null
        : projectEntryPath(activePath);
  const { themeAppearance: highlightTheme } = useAppearancePreferences();
  const messages = useMessages();
  const fileAccessSession = useEnvironmentQuery(
    environmentSession.sessionStateAtom(props.environmentId),
  );
  const fileEnvironment = useEnvironmentConnection(props.environmentId);
  const fileAccess = resolveFilesystemReadAccess(
    {
      isCatalogReady: fileEnvironment.isReady,
      connection: fileEnvironment.connection,
      session: fileAccessSession.data,
      sessionError: fileAccessSession.error,
    },
    messages,
  );
  const { canReadFiles } = fileAccess;
  const hasTabs = canReadFiles && props.viewerScope !== undefined;
  const workspaceRoot = props.workspaceDrafts?.cwd ?? props.cwd;
  const treeActions = useFileListActions(
    props.environmentId,
    props.cwd,
    props.composerDraftKey ?? null,
    workspaceRoot,
  );
  const openedFileActions = useFileListActions(
    props.environmentId,
    workspaceRoot,
    props.composerDraftKey ?? null,
  );
  const afterSheetCloses = (action: () => void) => {
    if (closeInspectorSheet) closeInspectorSheet(action);
    else action();
  };
  const handleCloseFile = (path: string) => {
    if (props.displayedFile?.path === path) {
      afterSheetCloses(props.displayedFile.close);
    } else {
      closeFileTab(props.viewerScope ?? null, path);
    }
  };
  const drafts = useWorkspaceFileDraftsMenu(
    props.environmentId,
    props.workspaceDrafts?.cwd ?? props.cwd,
    canReadFiles,
    (path) => afterSheetCloses(() => (props.workspaceDrafts?.open ?? props.onSelectOpenFile)(path)),
  );
  const entriesQuery = useFileTreeEntries({
    environmentId: props.environmentId,
    cwd: props.cwd,
    enabled: canReadFiles,
    selectedPath,
    selectionScope: props.viewerScope,
  });
  const { searchQuery, setSearchQuery } = entriesQuery;
  const handlePreviewFile = (relativePath: string) => {
    preloadWorkspaceFileContents({
      cwd: props.cwd,
      environmentId: props.environmentId,
      relativePath: projectPanelPath(relativePath),
      theme: highlightTheme,
    });
  };
  const fileTree = (
    <FileTreeBrowser
      revealSelection={entriesQuery.revealSelection}
      ready={entriesQuery.ready || !canReadFiles}
      anchor={canReadFiles ? entriesQuery.anchor : null}
      onAnchorChange={entriesQuery.onAnchorChange}
      expandedPaths={entriesQuery.expandedPaths}
      setExpandedPaths={entriesQuery.setExpandedPaths}
      entries={entriesQuery.entries}
      loadingDirectories={entriesQuery.loadingDirectories}
      onLoadDirectory={entriesQuery.loadDirectory}
      error={
        canReadFiles
          ? entriesQuery.error
          : fileAccess.isPending
            ? null
            : (fileAccess.error ?? gt`This connection cannot read host files.`)
      }
      isPending={fileAccess.isPending || entriesQuery.isPending}
      isRefreshing={entriesQuery.isRefreshing}
      searchQuery={searchQuery}
      searchEntries={entriesQuery.searchEntries}
      searchTruncated={entriesQuery.searchTruncated}
      selectedPath={selectedPath}
      selectionViewerKey={props.viewerScope?.key}
      onPreviewFile={handlePreviewFile}
      onRefresh={entriesQuery.refresh}
      onSelectFile={(path) => afterSheetCloses(() => props.onSelectFile(path))}
      fileActions={treeActions}
    />
  );

  return (
    <SheetPane>
      <FilePicker
        key={viewerKey}
        insetHorizontal
        opened={
          hasTabs
            ? {
                files,
                onClose: handleCloseFile,
                fileActions: openedFileActions,
                onSelect: (path) => afterSheetCloses(() => props.onSelectOpenFile(path)),
              }
            : undefined
        }
        renderHeader={(browse, toggle) => (
          <AppBar
            title={gt({ context: "screen title, workspace files" })`Files`}
            subtitle={props.projectName}
            menus={drafts ? [drafts] : undefined}
            trailing={toggle}
            search={
              browse
                ? {
                    value: searchQuery,
                    onChangeText: setSearchQuery,
                    placeholder: gt`Search files`,
                  }
                : null
            }
            refresh={
              browse
                ? { accessibilityLabel: gt`Refresh files`, onPress: entriesQuery.refresh }
                : undefined
            }
          />
        )}
      >
        {fileTree}
      </FilePicker>
    </SheetPane>
  );
}
