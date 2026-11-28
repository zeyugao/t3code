import { resolveFilesystemReadAccess } from "@t3tools/client-runtime/state/filesystem";
import { projectEntryPath, projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { environmentSession } from "../../state/session";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { AppBar } from "../../components/ui/AppBar";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useGT, useMessages } from "gt-react-native";
import { use } from "react";
import { SheetPane } from "../../components/ui/SheetPane";

import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentConnection } from "../../state/presentation";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { FileTreeBrowser } from "./FileTreeBrowser";
import { useFileTreeEntries } from "./useFileTreeEntries";
import { preloadWorkspaceFileContents } from "./preload-workspace-file";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { useActiveFilePath } from "./file-viewer-store";
import type { ViewerScope } from "./file-viewer-state";
import { useWorkspaceFileDraftsMenu } from "./use-workspace-file-drafts-menu";

export function ThreadFileNavigatorPane(props: {
  readonly cwd: string;
  readonly environmentId: EnvironmentId;
  readonly projectName: string;
  readonly selectedPath?: string | null;
  readonly workspaceDrafts?: { readonly cwd: string; readonly open: (path: string) => void };
  readonly viewerScope?: ViewerScope;
  readonly onSelectFile: (path: string) => void;
}) {
  const gt = useGT();
  const workspaceKey = JSON.stringify([props.environmentId, props.cwd]);
  const closeInspectorSheet = use(InspectorSheetContext);
  const activePath = useActiveFilePath(props.viewerScope ?? null);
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
  const drafts = useWorkspaceFileDraftsMenu(
    props.environmentId,
    props.workspaceDrafts?.cwd ?? props.cwd,
    canReadFiles,
    (path) => {
      const open = props.workspaceDrafts?.open ?? props.onSelectFile;
      if (closeInspectorSheet) closeInspectorSheet(() => open(path));
      else open(path);
    },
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
      key={workspaceKey}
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
      searchResultPaths={entriesQuery.searchResultPaths}
      searchTruncated={entriesQuery.searchTruncated}
      selectedPath={selectedPath}
      selectionViewerKey={props.viewerScope?.key}
      onPreviewFile={handlePreviewFile}
      onRefresh={entriesQuery.refresh}
      onSelectFile={(path) => {
        if (closeInspectorSheet) closeInspectorSheet(() => props.onSelectFile(path));
        else props.onSelectFile(path);
      }}
    />
  );

  return (
    <SheetPane>
      <AppBar
        title={gt({ context: "screen title, workspace files" })`Files`}
        subtitle={props.projectName}
        menus={drafts ? [drafts] : undefined}
        search={{
          value: searchQuery,
          onChangeText: setSearchQuery,
          placeholder: gt`Search files`,
        }}
        refresh={{ accessibilityLabel: gt`Refresh files`, onPress: entriesQuery.refresh }}
      />
      <ScreenContent insetHorizontal avoidsKeyboard>
        {fileTree}
      </ScreenContent>
    </SheetPane>
  );
}
