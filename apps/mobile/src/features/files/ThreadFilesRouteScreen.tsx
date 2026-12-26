import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import { projectEntryPath, projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { resolveFilesystemReadAccess } from "@t3tools/client-runtime/state/filesystem";
import { environmentSession } from "../../state/session";
import {
  CommonActions,
  StackActions,
  useIsFocused,
  useNavigation,
  usePreventRemove,
  useRoute,
  type StaticScreenProps,
} from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useGT, useMessages } from "gt-react-native";
import {
  type ReactNode,
  type Ref,
  use,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState, Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { useAtomValue } from "@effect/atom-react";
import type { AssetResource } from "@t3tools/contracts/assets";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  PROJECT_EDIT_FILE_MAX_BYTES,
  ProjectReadFileError,
  type ProjectReadFileResult,
} from "@t3tools/contracts/project";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";
import { FILE_COMMENT_SECTION_TITLE } from "@t3tools/shared/reviewCommentFormat";
import * as Option from "effect/Option";
import { videoMimeType } from "@t3tools/shared/video";
import {
  filePreviewKind,
  isWorkspaceBrowserPreviewPath,
  isWorkspaceImagePreviewPath,
  mediaMimeTypeFromExtension,
} from "@t3tools/shared/filePreview";
import { mediaFileReference } from "@t3tools/client-runtime/media-reference";
import { FileEditor, type FileEditorHandle } from "./FileEditor";
import { useNativeLayoutMetrics } from "../../native/native-layout-metrics";
import { FileHeader, type FileHeaderProps } from "./FileHeader";
import { ThreadFileViewContext, type FileLayout } from "./thread-file-view";
import { fileEditDraftStore, useFileEditDraftIndex } from "./file-edit-draft-store";
import {
  fileEditBase,
  fileEditCaretForLine,
  fileEditKey,
  FILE_EDIT_DRAFT_LIMIT,
  type FileEditSession,
  type FileEditTarget,
} from "./file-edit-draft";
import * as Dialog from "../../components/ui/Dialog";

import { ScreenContent } from "../../components/ui/ScreenContent";
import { filePreviewDelimiter, parseDelimitedPreview } from "@t3tools/shared/delimitedPreview";
import { DelimitedFilePreview } from "./DelimitedFilePreview";
import { AudioFilePreview } from "./AudioFilePreview";
import { EpubFilePreview } from "./EpubFilePreview";
import { EmptyState } from "../../components/ui/EmptyState";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { LoadingScreen } from "../../components/LoadingScreen";
import { attachmentTextAtom, noAttachmentText } from "../../lib/attachmentDocument";
import { useShownValue } from "../../lib/useShownValue";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useDelayedStatus } from "../../lib/useDelayedStatus";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import type { MediaVideoPreviewSource } from "../../lib/videoPreviewSource";
import { useMediaActions } from "../../state/mediaActions";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { type MediaActionsSource } from "../../lib/mediaActionsSource";
import { useThreadSelection } from "../../state/use-thread-selection";
import { useSelectedThreadWorktree } from "../../state/use-selected-thread-worktree";
import { useFreshAssetUrl, useUnloadedAssetUrl } from "../../state/assets";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentConnection } from "../../state/presentation";
import { projectEnvironment } from "../../state/projects";
import type { AssetUrlFailureReason } from "../../state/asset-url-state";
import { Inspector, useWorkspacePaneState } from "../layout/AdaptiveWorkspaceLayout";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { WorkspaceInspectorSheet } from "../layout/workspace-inspector-sheet";
import { InspectorCloseContext } from "../layout/inspector-bar-store";
import { ThreadRouteScreen } from "../threads/ThreadRouteScreen";
import { FilePreviewLoading, FilePreviewNotice } from "./FilePreviewFeedback";
import { FileMarkdownPreview } from "./FileMarkdownPreview";
import { FileTreeBrowser } from "./FileTreeBrowser";
import { FilePicker } from "./FilePicker";
import { useFileTreeEntries } from "./useFileTreeEntries";
import { preloadWorkspaceFileContents } from "./preload-workspace-file";
import { buildNativeSourceCommentData } from "./nativeSourceFileAdapter";
import { prepareSourceFileDocument } from "./source-file-document";
import { supportsSourceEditor } from "./SourceEditorInput";
import { SourceFileSurface } from "./SourceFileSurface";
import { ReviewSelectionActionBar } from "../review/ReviewSheet";
import { useReviewCommentSelectionController } from "../review/useReviewCommentSelectionController";
import { ThreadFileNavigatorPane } from "./thread-file-navigator-pane";
import { useWorkspaceFileDraftsMenu } from "./use-workspace-file-drafts-menu";
import { useFileListActions } from "./use-file-list-actions";
import { AppBar } from "../../components/ui/AppBar";
import { usePaneRole } from "../../components/ui/Pane";
import { Toast } from "../../components/ui/Toast";
import type { AppBarAction, AppBarMenu } from "../../components/ui/AppBar.types";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  closeFile,
  closeOtherFiles,
  fileTabScope,
  treeScope,
  type FileReadingPosition,
  type FileViewMode,
  type ViewerScope,
} from "./file-viewer-state";
import {
  closeFileTab,
  fileViewerStore,
  useFileViewerReady,
  useOpenFiles,
} from "./file-viewer-store";
import {
  advanceFileOpening,
  afterFileScrollCapture,
  containsSourceLine,
  type FileOpening,
  type FileScrollCapture,
} from "./file-reading-position";
import {
  documentLinkDrillsIn,
  fileViewerDestination,
  focusFileTab,
  settleDocumentLink,
  type FileViewerRouteParams,
} from "./file-viewer-navigation";
import { useContentTopInset, useUnadjustedBottomInset } from "../../components/ui/useBarInset";
import { WorkspaceFileImagePreview } from "./WorkspaceFileImagePreview";
import { WorkspaceFilePreviewError } from "./WorkspaceFilePreviewError";
import { WorkspaceFileVideoPreview } from "./WorkspaceFileVideoPreview";
import { WorkspaceFileWebPreview } from "./WorkspaceFileWebPreview";
import {
  basename,
  fileHeaderSubtitle,
  fileRoutePathSegments,
  fileViewPreferenceKey,
  resolveFileLinkPath,
  resolveWorkspaceFilePath,
  resolveWorkspaceRelativeFilePath,
  isAudioPreviewFile,
  isMarkdownPreviewFile,
  isSvgImagePreviewFile,
  isVideoPreviewFile,
  needsWorkspaceFileContents,
} from "./filePath";
import { useWorkspaceFileAssetUrlState } from "./workspaceFileAssetUrl";
import { MOBILE_FULL_FILE_MAX_BYTES, useFullFileText } from "./useFullFileText";

const NO_FILE_OVERLAY = Atom.make(null);
const NO_FILE_WRITE_PERMISSION = Atom.make(false);
const isProjectReadFileError = Schema.is(ProjectReadFileError);

function FilesBrowserHeader(props: {
  readonly projectName: string;
  readonly searchQuery: string;
  readonly onSearchQueryChange: (query: string) => void;
  readonly onRefresh: () => void;
  readonly onBack: () => void;
  readonly action?: AppBarAction;
  readonly showBack?: boolean;
  readonly drafts?: AppBarMenu;
  readonly showSearch?: boolean;
  readonly trailing?: ReactNode;
}) {
  const gt = useGT();
  const showSearch = props.showSearch ?? true;
  return (
    <AppBar
      title={gt({ context: "screen title, workspace files" })`Files`}
      subtitle={props.projectName}
      onBack={props.onBack}
      backInSplitView={
        props.showBack
          ? { accessibilityLabel: gt`Back`, icon: "chevron.left", onPress: props.onBack }
          : undefined
      }
      guardBack={false}
      hideBottomBorder
      matchSearchSurface={showSearch}
      actions={props.action ? [props.action] : undefined}
      menus={props.drafts ? [props.drafts] : undefined}
      trailing={props.trailing}
      search={
        showSearch
          ? {
              value: props.searchQuery,
              onChangeText: props.onSearchQueryChange,
              placeholder: gt`Search files`,
              closeAccessibilityLabel: gt`Close file search`,
              clearAccessibilityLabel: gt`Clear file search`,
            }
          : null
      }
      refresh={
        showSearch ? { accessibilityLabel: gt`Refresh files`, onPress: props.onRefresh } : undefined
      }
    />
  );
}

function firstRouteParam(value: string | string[] | undefined): string | null {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.trim().length === 0 ? null : first;
}

function normalizeRoutePath(value: string | string[] | undefined): string | null {
  const path = Array.isArray(value) ? value.join("/") : value;
  if (path === undefined || path.trim().length === 0) {
    return null;
  }
  return path;
}

function normalizeRouteLine(value: string | null): number | null {
  if (value === null) {
    return null;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function defaultViewMode(path: string | null): FileViewMode {
  return path !== null &&
    (isWorkspaceBrowserPreviewPath(path) ||
      isWorkspaceImagePreviewPath(path) ||
      isVideoPreviewFile(path) ||
      isAudioPreviewFile(path) ||
      filePreviewKind({ name: path }) === "epub" ||
      filePreviewDelimiter({ name: path }) !== null)
    ? "preview"
    : "source";
}

function FileContent(props: {
  readonly activeMode: FileViewMode;
  readonly cwd: string;
  readonly environmentId: EnvironmentId;
  readonly previewUri: string | null;
  readonly previewFailure: AssetUrlFailureReason | null;
  readonly onRetryPreview: () => void;
  readonly videoSource: MediaVideoPreviewSource | null;
  readonly mediaSource?: MediaActionsSource;
  readonly resolveVideoUri: () => Promise<string | null>;
  readonly previewRevision: number;
  readonly fileContents: string | null;
  readonly textPending: boolean;
  readonly fileError: string | null;
  readonly relativePath: string;
  readonly threadId: ThreadId | null;
  readonly initialLine: number | null;
  readonly previewRequest?: () => void;
  readonly position?: FileReadingPosition;
  readonly pdfPage?: number;
  readonly viewerScope: ViewerScope;
  readonly focused: boolean;
  readonly captureRef: Ref<FileScrollCapture>;
  readonly onOpenFile: (path: string, line?: number) => void;
  readonly truncated: boolean;
  /** Renders Markdown in lazily parsed chunks; set for files past the 1 MB preview. */
  readonly selectable: boolean;
  readonly selectedRowIds?: ReadonlyArray<string>;
  readonly onPressLine?: (input: {
    readonly rowId: string;
    readonly gesture: "tap" | "longPress";
  }) => void;
  readonly onRefresh?: () => Promise<void> | void;
}) {
  const gt = useGT();
  const file = useUnloadedAssetUrl(props.previewUri, props.previewRevision);
  const loadEvents = {
    onLoad: () => file.setLoaded(true),
    onLoadError: () => file.setLoaded(false),
  };
  const { viewerScope, relativePath, focused } = props;
  const positionWriter = useRef<ReturnType<typeof fileViewerStore.startPositionCapture>>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds this renderer to the current tab lifetime before accepting native scroll samples
  useLayoutEffect(() => {
    if (focused)
      positionWriter.current = fileViewerStore.startPositionCapture(viewerScope, relativePath);
  }, [viewerScope, relativePath, focused]);
  const onPositionChange = (position: FileReadingPosition) => positionWriter.current?.(position);
  // Reopening a mutable host file must not reuse a poster from an earlier visit.
  const thumbnailInstanceId = useId();
  const barOverlap = useContentTopInset();
  const [lastText, setLastText] = useState(() => ({
    contents: props.fileContents,
    truncated: props.truncated,
  }));
  const keepReading =
    props.textPending &&
    lastText.contents !== null &&
    (props.fileContents === null || (props.truncated && !lastText.truncated));
  const contents = keepReading ? lastText.contents : props.fileContents;
  const truncated = keepReading ? lastText.truncated : props.truncated;
  if (contents !== null && (contents !== lastText.contents || truncated !== lastText.truncated))
    setLastText({ contents, truncated });
  const reservedHeaderInset = truncated ? barOverlap : 0;
  const isMarkdown = isMarkdownPreviewFile(props.relativePath);
  const delimiter = filePreviewDelimiter({ name: props.relativePath });
  const isBrowserFile = isWorkspaceBrowserPreviewPath(props.relativePath);
  const isImageFile = isWorkspaceImagePreviewPath(props.relativePath);
  const isVideoFile = isVideoPreviewFile(props.relativePath);
  const isAudioFile = isAudioPreviewFile(props.relativePath);
  const isEpubFile = filePreviewKind({ name: props.relativePath }) === "epub";
  const needsAssetUrl =
    isVideoFile ||
    isAudioFile ||
    isEpubFile ||
    (props.activeMode === "preview" && (isImageFile || isBrowserFile));

  if (needsAssetUrl && props.previewFailure !== null) {
    return (
      <WorkspaceFilePreviewError
        environmentId={props.environmentId}
        reason={props.previewFailure}
        onRetry={props.onRetryPreview}
      />
    );
  }

  if (isVideoFile) {
    return (
      <WorkspaceFileVideoPreview
        key={props.previewRevision}
        name={basename(props.relativePath)}
        thumbnailKey={`workspace-video:${thumbnailInstanceId}:${props.previewRevision}`}
        uri={props.previewUri}
        source={props.videoSource}
        resolvePlaybackUri={props.resolveVideoUri}
      />
    );
  }

  if (isAudioFile) {
    return file.url === null ? (
      <FilePreviewLoading message={gt`Loading file...`} />
    ) : (
      <AudioFilePreview
        key={props.previewRevision}
        uri={file.url}
        environmentId={props.environmentId}
        onRetry={props.onRetryPreview}
        onLoaded={file.setLoaded}
      />
    );
  }

  if (isEpubFile)
    return (
      <EpubFilePreview
        key={file.url}
        uri={file.url}
        name={basename(props.relativePath)}
        {...loadEvents}
      />
    );

  if (props.activeMode === "preview" && isImageFile) {
    if (isSvgImagePreviewFile(props.relativePath)) {
      return <WorkspaceFileWebPreview key={props.previewRevision} uri={file.url} {...loadEvents} />;
    }
    return (
      <WorkspaceFileImagePreview
        key={props.previewRevision}
        accessibilityLabel={basename(props.relativePath)}
        uri={props.previewUri}
        actionsSource={props.mediaSource}
      />
    );
  }

  if (props.activeMode === "preview" && isBrowserFile) {
    return (
      <WorkspaceFileWebPreview
        key={props.previewRevision}
        uri={file.url}
        page={props.pdfPage}
        onPageChange={(page) => positionWriter.current?.(page)}
        {...loadEvents}
      />
    );
  }

  if (props.fileError && contents === null) {
    return (
      <View className="flex-1 items-center justify-center bg-sheet px-6">
        <EmptyState title={gt`File unavailable`} detail={props.fileError} />
      </View>
    );
  }

  if (contents === null) {
    return <FilePreviewLoading message={gt`Loading file...`} />;
  }

  return (
    <View className="flex-1 bg-sheet" style={{ paddingTop: reservedHeaderInset }}>
      {truncated ? (
        <FilePreviewNotice title={gt`Partial file`}>
          {gt`Preview limited to the first 1 MB of a truncated file.`}
        </FilePreviewNotice>
      ) : null}
      {props.activeMode === "preview" && delimiter ? (
        <DelimitedFilePreview
          table={parseDelimitedPreview(contents, delimiter, {
            inputComplete: !truncated,
          })}
        />
      ) : props.activeMode === "preview" && isMarkdown ? (
        <FileMarkdownPreview
          cwd={props.cwd}
          environmentId={props.environmentId}
          markdown={contents}
          headerInsetTop={truncated ? 0 : undefined}
          relativePath={props.relativePath}
          previewRequest={props.previewRequest}
          position={props.position}
          onPositionChange={onPositionChange}
          captureRef={props.captureRef}
          onOpenFile={props.onOpenFile}
          threadId={props.threadId}
          onRefresh={props.onRefresh}
        />
      ) : (
        <SourceFileSurface
          contents={contents}
          path={props.relativePath}
          initialLine={props.initialLine}
          position={props.position}
          onPositionChange={onPositionChange}
          captureRef={props.captureRef}
          headerInsetTop={truncated ? 0 : undefined}
          selectable={props.selectable}
          selectedRowIds={props.selectedRowIds}
          onPressLine={props.onPressLine}
          onRefresh={props.onRefresh}
        />
      )}
    </View>
  );
}

type ThreadFilesRouteScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly threadId?: string;
  readonly cwd?: string;
  readonly projectName?: string;
  readonly composerDraftKey?: string;
}>;

type ThreadFileRouteScreenProps = StaticScreenProps<FileViewerRouteParams>;

function useThreadFilesWorkspace(params: {
  readonly environmentId?: string | string[];
  readonly threadId?: string | string[];
  readonly cwd?: string | string[];
  readonly projectName?: string | string[];
  readonly path?: string | string[];
}) {
  const routeEnvironmentId = firstRouteParam(params.environmentId);
  const routeThreadId = firstRouteParam(params.threadId);
  const routeCwd = firstRouteParam(params.cwd);
  const routeProjectName = firstRouteParam(params.projectName);
  const { selectedThread, selectedThreadProject } = useThreadSelection();
  const { selectedThreadCwd } = useSelectedThreadWorktree();
  const environmentId =
    routeEnvironmentId !== null
      ? EnvironmentId.make(routeEnvironmentId)
      : (selectedThread?.environmentId ?? null);
  const threadId = routeThreadId !== null ? ThreadId.make(routeThreadId) : null;
  const project = selectedThreadProject as {
    readonly title?: string;
    readonly workspaceRoot?: string;
  } | null;

  const cwd = routeCwd ?? selectedThreadCwd ?? project?.workspaceRoot ?? null;
  const routePath = normalizeRoutePath(params.path);
  const workspacePath =
    routePath === null ? null : resolveWorkspaceRelativeFilePath(cwd, routePath);
  return {
    cwd,
    environmentId,
    projectName: routeProjectName ?? project?.title ?? "Files",
    relativePath:
      routePath === null
        ? null
        : workspacePath === null
          ? resolveFileLinkPath(cwd, routePath)
          : projectPanelPath(workspacePath),
    selectedThread,
    threadId,
  };
}

function FilesUnavailable({
  title,
  detail,
  onBack,
}: {
  title?: string;
  detail?: string;
  onBack: () => void;
}) {
  const gt = useGT();
  return (
    <View className="flex-1 bg-sheet">
      <AppBar
        title={gt({ context: "screen title, workspace files" })`Files`}
        onBack={onBack}
        onBackToList={onBack}
        hideBottomBorder
      />
      <ScreenContent>
        <View className="flex-1 items-center justify-center px-6">
          <EmptyState
            title={title ?? gt`Files unavailable`}
            detail={detail ?? gt`This thread does not have an active workspace path.`}
          />
        </View>
      </ScreenContent>
    </View>
  );
}

function FilesToolbarBottomFade() {
  const sheetColor = String(useUniwindTheme()["--color-sheet"]);

  if (process.env.EXPO_OS !== "ios") {
    return null;
  }

  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="absolute inset-x-0 bottom-0 z-[1] h-28"
    >
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="files-toolbar-bottom-fade" x1="0%" x2="0%" y1="0%" y2="100%">
            <Stop offset="0%" stopColor={sheetColor} stopOpacity={0} />
            <Stop offset="58%" stopColor={sheetColor} stopOpacity={0.72} />
            <Stop offset="100%" stopColor={sheetColor} stopOpacity={0.96} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill="url(#files-toolbar-bottom-fade)" />
      </Svg>
    </View>
  );
}

export function ThreadFilesTreeScreen(props: ThreadFilesRouteScreenProps) {
  const navigation = useNavigation();
  const gt = useGT();
  const { fileInspector } = useWorkspacePaneState();
  const bottomInset = useUnadjustedBottomInset();
  const { themeAppearance: highlightTheme } = useAppearancePreferences();
  const { cwd, environmentId, projectName, selectedThread, threadId } = useThreadFilesWorkspace(
    props.route.params,
  );
  const composerDraftKey =
    environmentId !== null && threadId !== null
      ? scopedThreadKey(environmentId, threadId)
      : (props.route.params.composerDraftKey ?? null);
  const fileActions = useFileListActions(environmentId, cwd, composerDraftKey);
  const hasFileInspector = fileInspector.supported && threadId !== null;
  const viewerScope =
    environmentId !== null && cwd !== null ? fileTabScope(environmentId, cwd, threadId) : null;
  const pickerScope = hasFileInspector ? null : viewerScope;
  const files = useOpenFiles(pickerScope);
  const activeEntry = files.activePath === null ? null : projectEntryPath(files.activePath);
  const messages = useMessages();
  const fileAccessSession = useEnvironmentQuery(
    environmentId !== null ? environmentSession.sessionStateAtom(environmentId) : null,
  );
  const fileEnvironment = useEnvironmentConnection(environmentId);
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
  const entriesQuery = useFileTreeEntries({
    environmentId,
    cwd,
    enabled: canReadFiles && !hasFileInspector,
    selectedPath: activeEntry,
    selectionScope: viewerScope,
  });
  const { searchQuery, setSearchQuery } = entriesQuery;
  const handleReturnToThread = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
      return;
    }
    if (environmentId !== null && threadId !== null) {
      navigation.dispatch(
        StackActions.replace("Thread", {
          environmentId: String(environmentId),
          threadId: String(threadId),
        }),
      );
    }
  };

  const openFile = (path: string) => {
    if (environmentId === null || cwd === null) {
      return;
    }
    const params = {
      environmentId: String(environmentId),
      ...(threadId === null
        ? { cwd, projectName, composerDraftKey: props.route.params.composerDraftKey }
        : { threadId: String(threadId) }),
      path: fileRoutePathSegments(path),
    };
    if (threadId === null) {
      navigation.navigate("NewTaskFile", params);
      return;
    }
    if (hasFileInspector) {
      navigation.dispatch(StackActions.replace("ThreadFile", params));
      return;
    }
    navigation.navigate("ThreadFile", params);
  };
  const handleSelectFile = (path: string) => openFile(projectPanelPath(path));
  const drafts = useWorkspaceFileDraftsMenu(
    environmentId,
    cwd,
    canReadFiles && !hasFileInspector,
    openFile,
  );
  const renderInspector = () =>
    environmentId !== null && cwd !== null ? (
      <ThreadFileNavigatorPane
        cwd={cwd}
        environmentId={environmentId}
        projectName={projectName}
        viewerScope={viewerScope ?? undefined}
        onSelectOpenFile={openFile}
        composerDraftKey={composerDraftKey}
        onSelectFile={handleSelectFile}
      />
    ) : null;
  const handlePreviewFile = (relativePath: string) => {
    if (environmentId === null || cwd === null) {
      return;
    }
    preloadWorkspaceFileContents({
      cwd,
      environmentId,
      relativePath,
      theme: highlightTheme,
    });
  };
  if (environmentId === null || (threadId !== null && selectedThread === null)) {
    if (hasFileInspector) {
      return (
        <ThreadRouteScreen
          onReturnToThread={handleReturnToThread}
          renderInspector={renderInspector}
          route={props.route}
        />
      );
    }
    return <LoadingScreen message={gt`Opening files...`} messagePlacement="above-spinner" />;
  }

  if (!canReadFiles) {
    if (fileAccess.isPending) {
      return (
        <LoadingScreen message={gt`Checking file access...`} messagePlacement="above-spinner" />
      );
    }
    return (
      <FilesUnavailable
        detail={fileAccess.error ?? gt`This connection cannot read host files.`}
        onBack={handleReturnToThread}
      />
    );
  }
  if (cwd === null) {
    return <FilesUnavailable onBack={handleReturnToThread} />;
  }

  if (hasFileInspector) {
    return (
      <ThreadRouteScreen
        onReturnToThread={handleReturnToThread}
        renderInspector={renderInspector}
        route={props.route}
      />
    );
  }

  return (
    <View className="flex-1">
      <FilePicker
        key={JSON.stringify([environmentId, cwd, viewerScope?.key])}
        opened={{
          files,
          onClose: (path) => closeFileTab(viewerScope, path),
          onPreview: handlePreviewFile,
          onSelect: openFile,
          fileActions,
        }}
        renderHeader={(browse, toggle) => (
          <FilesBrowserHeader
            projectName={projectName}
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            onRefresh={entriesQuery.refresh}
            onBack={handleReturnToThread}
            drafts={drafts}
            showSearch={browse}
            trailing={toggle}
          />
        )}
      >
        <FileTreeBrowser
          revealSelection={entriesQuery.revealSelection}
          ready={entriesQuery.ready}
          anchor={entriesQuery.anchor}
          onAnchorChange={entriesQuery.onAnchorChange}
          expandedPaths={entriesQuery.expandedPaths}
          setExpandedPaths={entriesQuery.setExpandedPaths}
          entries={entriesQuery.entries}
          loadingDirectories={entriesQuery.loadingDirectories}
          onLoadDirectory={entriesQuery.loadDirectory}
          error={entriesQuery.error}
          isPending={entriesQuery.isPending}
          isRefreshing={entriesQuery.isRefreshing}
          searchQuery={searchQuery}
          searchEntries={entriesQuery.searchEntries}
          searchTruncated={entriesQuery.searchTruncated}
          selectedPath={activeEntry}
          selectionViewerKey={viewerScope?.key}
          onPreviewFile={(path) => handlePreviewFile(projectPanelPath(path))}
          onRefresh={entriesQuery.refresh}
          onSelectFile={handleSelectFile}
          bottomPadding={bottomInset}
          fileActions={fileActions}
        />
        <FilesToolbarBottomFade />
      </FilePicker>
    </View>
  );
}

function useViewerScrollCapture(
  navigation: NativeStackNavigationProp<ReactNavigation.RootParamList>,
) {
  const captureRef = useRef<FileScrollCapture>(null);
  const actionNumber = useRef(0);
  const cancelPendingAction = () => {
    actionNumber.current++;
  };
  const captureBeforeAction = (next: () => void) => {
    const request = ++actionNumber.current;
    const state = navigation.getState();
    const origin = state?.routes[state.index];
    afterFileScrollCapture(captureRef.current, () => {
      const current = navigation.getState();
      if (
        request === actionNumber.current &&
        navigation.isFocused() &&
        current?.routes[current.index] === origin
      )
        next();
    });
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- captures native and hardware Back without intercepting dismissal, and flushes the background sample after it arrives
  useLayoutEffect(() => {
    const capture = () => {
      void captureRef.current?.()?.catch(() => undefined);
    };
    const removeBack = navigation.addListener("beforeRemove", capture);
    const removeTransition = navigation.addListener("transitionStart", ({ data }) => {
      if (data.closing) capture();
    });
    const appState = AppState.addEventListener("change", (status) => {
      if (status !== "active" && navigation.isFocused()) {
        afterFileScrollCapture(captureRef.current, () => {
          void fileViewerStore.flush();
        });
      }
    });
    return () => {
      removeBack();
      removeTransition();
      appState.remove();
    };
  }, [navigation]);
  const currentActionId = () => String(actionNumber.current);
  return { captureRef, captureBeforeAction, cancelPendingAction, currentActionId };
}

// Moving between the chat inspector and the main pane remounts the viewer. Keep the edit lease on the route.
function useFileViewerSession(params: FileViewerRouteParams) {
  const workspace = useThreadFilesWorkspace(params);
  const { cwd, environmentId, relativePath } = workspace;
  const targetPath =
    cwd !== null && relativePath !== null ? resolveWorkspaceFilePath(cwd, relativePath) : null;
  const editTarget: FileEditTarget | null =
    environmentId !== null &&
    cwd !== null &&
    targetPath !== null &&
    relativePath !== null &&
    resolveWorkspaceRelativeFilePath(cwd, targetPath) === relativePath
      ? { environmentId, cwd, relativePath }
      : null;
  const editKey = editTarget === null ? null : fileEditKey(editTarget);
  const [editSession, setEditSession] = useState<FileEditSession | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A mounted edit session holds the file's draft lease.
  useLayoutEffect(
    () => () => {
      if (editSession !== null) fileEditDraftStore.release(editSession.lease);
    },
    [editSession],
  );
  if (editSession && fileEditKey(editSession.initial.target) !== editKey) setEditSession(null);
  return { ...workspace, targetPath, editTarget, editKey, editSession, setEditSession };
}

export function ThreadFileScreen(props: ThreadFileRouteScreenProps) {
  const { fileInspector } = useWorkspacePaneState();
  const session = useFileViewerSession(props.route.params);
  const [ownView, setOwnView] = useState<FileLayout>("chat");
  const navigatorView = use(ThreadFileViewContext);
  const { view, setView } = navigatorView ?? { view: ownView, setView: setOwnView };
  const [railActions, setRailActions] = useState<ReadonlyArray<AppBarAction>>();
  const verticalBar = (useNativeLayoutMetrics()?.verticalBarEdge ?? "none") !== "none";
  // A full-screen thread covers the inspector column, so nothing can show beside it.
  const coversInspector = usePaneRole() === null && fileInspector.supported;
  // Without an inspector column, or without a chat, the file is a page with no layouts to change.
  const layout =
    fileInspector.supported && !coversInspector && props.route.params.threadId
      ? { view, setView }
      : undefined;
  const besideChat = layout?.view === "chat";
  const [page, setPage] = useState(layout);
  if (!besideChat && page?.view !== layout?.view) setPage(layout);
  const leaving = besideChat && navigatorView?.leaving === true;
  return (
    <>
      {besideChat ? (
        <ThreadRouteScreen
          route={props.route}
          inspectorFileRequest={props.route.params.path}
          inspectorActions={verticalBar ? railActions : undefined}
          renderInspector={() => (
            <FileViewer
              {...props}
              session={session}
              layout={{ ...layout, registerRail: verticalBar ? setRailActions : undefined }}
            />
          )}
        />
      ) : null}
      {!besideChat || leaving ? (
        <FileViewer
          {...props}
          session={session}
          coversInspector={coversInspector}
          layout={leaving ? page : layout}
          leaving={leaving}
        />
      ) : null}
    </>
  );
}

/** Most files open before this shows, so opening one doesn't flash a loading screen. */
function FileOpening(props: { readonly message: string }) {
  const message = useDelayedStatus("opening", props.message);
  return message === null ? null : <FilePreviewLoading message={message} />;
}

function FileViewer(
  props: ThreadFileRouteScreenProps & {
    readonly session: ReturnType<typeof useFileViewerSession>;
    readonly layout?: {
      view: FileLayout;
      setView: (view: FileLayout) => void;
      registerRail?: FileHeaderProps["registerRail"];
    };
    readonly coversInspector?: boolean;
    /** Sliding away while the viewer beside the chat takes over, so this one only draws. */
    readonly leaving?: boolean;
  },
) {
  const navigation = useNavigation<NativeStackNavigationProp<ReactNavigation.RootParamList>>();
  const route = useRoute();
  const routeFocused = useIsFocused();
  const focused = routeFocused && !props.leaving;
  const [visit, setVisit] = useState({ focused, number: 0 });
  if (visit.focused !== focused) setVisit({ focused, number: visit.number + Number(focused) });
  const { captureRef, captureBeforeAction, cancelPendingAction, currentActionId } =
    useViewerScrollCapture(navigation);
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const bottomInset = useUnadjustedBottomInset();
  const { appearance, setCodeWordBreak } = useAppearancePreferences();
  const params = props.route.params;
  const targetLine = normalizeRouteLine(firstRouteParam(params.line));
  const {
    cwd,
    environmentId,
    projectName,
    relativePath,
    selectedThread,
    threadId,
    targetPath,
    editTarget,
    editKey,
    editSession,
    setEditSession,
  } = props.session;
  const messages = useMessages();
  const fileAccessSession = useEnvironmentQuery(
    environmentId !== null ? environmentSession.sessionStateAtom(environmentId) : null,
  );
  const fileEnvironment = useEnvironmentConnection(environmentId);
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
  const metadata = useEnvironmentQuery(
    canReadFiles && environmentId !== null && targetPath !== null
      ? projectEnvironment.fileMetadata({ environmentId, input: { path: targetPath } })
      : null,
  );
  const metadataPending = !metadata.isSuccess && metadata.error === null;
  const directoryPath = metadata.data?.kind === "directory" ? targetPath : null;
  const composerDraftKey =
    environmentId !== null && threadId !== null
      ? scopedThreadKey(environmentId, threadId)
      : (params.composerDraftKey ?? null);
  const directoryActions = useFileListActions(environmentId, directoryPath, composerDraftKey, cwd);
  const ready = useFileViewerReady();
  const viewerScope = useMemo(
    () =>
      environmentId !== null && cwd !== null ? fileTabScope(environmentId, cwd, threadId) : null,
    [environmentId, cwd, threadId],
  );
  const files = useOpenFiles(viewerScope);
  const directorySelection =
    directoryPath !== null && files.activePath !== null && cwd !== null
      ? resolveWorkspaceRelativeFilePath(
          directoryPath,
          resolveWorkspaceFilePath(cwd, projectEntryPath(files.activePath)),
        )
      : null;
  const entriesQuery = useFileTreeEntries({
    environmentId,
    cwd: directoryPath,
    enabled: canReadFiles,
    selectedPath: directorySelection,
    selectionScope: viewerScope,
  });
  const { searchQuery, setSearchQuery } = entriesQuery;
  const tab = files.tabs.find(({ path }) => path === relativePath);
  const historical = params.fileOpened === true;
  const documentLinkOrigin = Array.isArray(params.documentLinkOrigin?.path)
    ? params.documentLinkOrigin
    : undefined;
  const closedHistoricalTab = ready && historical && tab === undefined;
  const [opening, setOpening] = useState<FileOpening>({
    path: relativePath,
    line: targetLine,
    lineRequest: params.lineRequest,
    revealLine: targetLine,
    visit: visit.number,
    forceSource: targetLine !== null,
    request: 0,
  });
  const nextOpening = advanceFileOpening(
    opening,
    relativePath,
    targetLine,
    params.lineRequest,
    visit.number,
  );
  if (nextOpening !== opening) setOpening(nextOpening);
  const consumedRequest = useRef<number | null>(null);
  const [textSelection, setTextSelection] = useState<{ path: string; line?: number } | null>(null);
  const editorRef = useRef<FileEditorHandle>(null);
  const canWrite = useAtomValue(
    environmentId === null
      ? NO_FILE_WRITE_PERMISSION
      : projectEnvironment.saveFile.permissionAtom(environmentId),
  );
  const connected = fileEnvironment.connection?.phase === "connected";
  const editorActive = editSession !== null;
  // The editor owns live input. Only the reader needs to subscribe to draft text.
  const editIndex = useFileEditDraftIndex(canReadFiles && !editorActive ? editTarget : null);
  if (textSelection && textSelection.path !== relativePath) setTextSelection(null);
  const [previewRevision, setPreviewRevision] = useState(0);
  const openingKey = JSON.stringify([
    viewerScope?.key,
    cwd,
    relativePath,
    visit.number,
    opening.request,
  ]);
  const [previewRequest, setPreviewRequest] = useState<{
    readonly openingKey: string;
    readonly finish: () => void;
  }>();
  if (previewRequest && previewRequest.openingKey !== openingKey) setPreviewRequest(undefined);
  const hasTab = tab !== undefined;
  const [fullScreenPreview, setFullScreenPreview] = useState<FilePreviewSource | null>(null);
  const isVideoFile = relativePath !== null && isVideoPreviewFile(relativePath);
  const isAudioFile = relativePath !== null && !isVideoFile && isAudioPreviewFile(relativePath);
  const isEpubFile = relativePath !== null && filePreviewKind({ name: relativePath }) === "epub";
  const isBrowserFile =
    relativePath !== null && !isVideoFile && isWorkspaceBrowserPreviewPath(relativePath);
  const isImageFile =
    relativePath !== null && !isVideoFile && isWorkspaceImagePreviewPath(relativePath);
  const canPreview =
    relativePath !== null &&
    (isMarkdownPreviewFile(relativePath) ||
      isBrowserFile ||
      isImageFile ||
      isVideoFile ||
      isAudioFile ||
      isEpubFile ||
      filePreviewDelimiter({ name: relativePath }) !== null);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const preferenceKey = relativePath === null ? null : fileViewPreferenceKey(relativePath);
  const preferencesReady = preferenceKey === null || !AsyncResult.isInitial(preferences);
  const preferredMode =
    preferenceKey !== null && AsyncResult.isSuccess(preferences)
      ? preferences.value[preferenceKey]
      : undefined;
  const initialMode = preferredMode ?? defaultViewMode(relativePath);
  const activeMode =
    opening.forceSource || (editorActive && supportsSourceEditor)
      ? "source"
      : (tab?.mode ?? initialMode);
  const setMode = (mode: FileViewMode) => {
    if (relativePath === null) return;
    const rememberMode = () => {
      if (preferenceKey !== null && preferredMode !== mode) {
        void savePreferences({ [preferenceKey]: mode });
      }
    };
    const markdownPreview = mode === "preview" && isMarkdownPreviewFile(relativePath);
    const changesMode = mode !== activeMode || opening.forceSource;
    if (!changesMode && !markdownPreview) return rememberMode();
    captureBeforeAction(() => {
      if (markdownPreview && fileContents !== null && !waitingForPosition) {
        const request = {
          openingKey,
          finish: () => setPreviewRequest((current) => (current === request ? undefined : current)),
        };
        setPreviewRequest(request);
      } else {
        setPreviewRequest(undefined);
      }
      rememberMode();
      if (!changesMode) return;
      setOpening((current) => ({ ...current, forceSource: false, revealLine: null }));
      if (mode !== activeMode) setTextSelection(null);
      fileViewerStore.updateTab(viewerScope, relativePath, (current) => ({
        ...current,
        mode,
        ...(mode !== activeMode && current.position
          ? {
              position: markdownPreview
                ? { ...current.position, renderer: "source" }
                : { line: current.position.line, offset: 0 },
            }
          : {}),
      }));
    });
  };
  const resolvedActiveMode =
    isVideoFile || isAudioFile || isEpubFile ? "preview" : canPreview ? activeMode : "source";
  // Metadata is needed only to distinguish directories; file contents can load concurrently.
  const needsFileContents = needsWorkspaceFileContents({
    relativePath,
    metadataKind: metadata.data?.kind,
    activeMode:
      !ready && isBrowserFile && filePreviewKind({ name: relativePath ?? "" }) !== "pdf"
        ? "source"
        : resolvedActiveMode,
  });
  const fileQuery = useEnvironmentQuery(
    canReadFiles &&
      environmentId !== null &&
      cwd !== null &&
      relativePath !== null &&
      needsFileContents
      ? projectEnvironment.readFile({
          environmentId,
          input: { cwd, relativePath, withRevision: true },
        })
      : null,
  );
  const fileOverlay = useAtomValue(
    canReadFiles && editTarget ? projectEnvironment.optimisticFile(editTarget) : NO_FILE_OVERLAY,
  );
  const fileData = fileOverlay?.data ?? (fileQuery.data as ProjectReadFileResult | null);
  const [fileRefreshCount, setFileRefreshCount] = useState(0);
  const fullFile = useFullFileText({
    environmentId,
    threadId,
    cwd,
    relativePath,
    absolutePath:
      fileData?.truncated === true && fileData.byteLength <= MOBILE_FULL_FILE_MAX_BYTES
        ? targetPath
        : null,
    revision: `${fileData?.byteLength ?? 0}:${fileRefreshCount}`,
  });
  const assetPreviewPath =
    !metadataPending &&
    directoryPath === null &&
    (isBrowserFile || isImageFile || isVideoFile || isAudioFile || isEpubFile)
      ? relativePath
      : null;
  const assetPreview = useWorkspaceFileAssetUrlState({
    cwd,
    environmentId,
    relativePath: assetPreviewPath,
    threadId,
    draftCwd: threadId === null ? cwd : null,
  });
  const assetPreviewUri = assetPreview._tag === "Success" ? assetPreview.url : null;
  // The server reads only UTF-8. Like web, a file it rejects is decoded from its downloaded bytes,
  // which covers GBK/GB18030. This preview never supplies an edit base.
  const needsDecodedText =
    isProjectReadFileError(fileQuery.failure) && fileQuery.failure.failure === "binary_file";
  const decodedTextResource: AssetResource | null =
    !needsDecodedText || targetPath === null || relativePath === null
      ? null
      : threadId !== null
        ? { _tag: "media-file", threadId, path: targetPath, disposition: "attachment" }
        : cwd === null
          ? null
          : { _tag: "draft-workspace-file", cwd, path: targetPath, disposition: "attachment" };
  const decodedTextUrlResult = useFreshAssetUrl(environmentId, decodedTextResource, 0);
  const decodedTextUrl =
    AsyncResult.isSuccess(decodedTextUrlResult) && !decodedTextUrlResult.waiting
      ? decodedTextUrlResult.value
      : null;
  const decodedTextResult = useAtomValue(
    decodedTextUrl !== null && decodedTextResource !== null
      ? attachmentTextAtom({
          uri: decodedTextUrl.url,
          authorizedAt: decodedTextUrl.authorizedAt,
          environmentId,
          resource: decodedTextResource,
          sizeBytes: metadata.data?.byteLength ?? 0,
          revision: fileRefreshCount,
        })
      : noAttachmentText,
  );
  // Offline, `fileQuery` fails for the connection and no longer says that the file needs decoding.
  const shownDecodedText = useShownValue(
    JSON.stringify([environmentId, threadId, cwd, targetPath, fileRefreshCount]),
    AsyncResult.isSuccess(decodedTextResult) ? decodedTextResult.value : null,
  );
  const decodedText =
    fileData === null && (needsDecodedText || !isProjectReadFileError(fileQuery.failure))
      ? shownDecodedText
      : null;
  const decodedTextPending =
    needsDecodedText &&
    decodedText === null &&
    !AsyncResult.isFailure(decodedTextResult) &&
    !AsyncResult.isFailure(decodedTextUrlResult);
  const fileContents = fullFile.text ?? fileData?.contents ?? decodedText?.text ?? null;
  const fileTruncated =
    (fileData?.truncated === true && fullFile.text === null) || decodedText?.truncated === true;
  const openingLine = opening.revealLine ?? tab?.position?.line;
  const waitingForPosition =
    fullFile.pending &&
    fileTruncated &&
    fileContents !== null &&
    openingLine !== undefined &&
    !containsSourceLine(fileContents, openingLine);
  const leaveViewer = () => {
    if (navigation.canGoBack()) {
      const action = { ...CommonActions.goBack(), leavingFiles: true };
      navigation.dispatch(action);
    } else if (environmentId !== null && threadId !== null) {
      navigation.dispatch(
        StackActions.replace("Thread", {
          environmentId: String(environmentId),
          threadId: String(threadId),
        }),
      );
    } else if (environmentId !== null && cwd !== null) {
      navigation.dispatch(
        StackActions.replace("NewTaskFiles", {
          environmentId,
          cwd,
          projectName,
          composerDraftKey: params.composerDraftKey,
        }),
      );
    }
  };
  const skipHistoricalViewer = useEffectEvent(leaveViewer);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- settles document navigation, records file visits, and skips closed entries on Back
  useLayoutEffect(() => {
    if (
      !ready ||
      !preferencesReady ||
      !focused ||
      !navigation.isFocused() ||
      viewerScope === null ||
      relativePath === null
    )
      return;
    const current = fileViewerStore.tabs(viewerScope);
    const next = focusFileTab(
      current,
      relativePath,
      historical,
      preferenceKey === null ? undefined : initialMode,
    );
    if (next === null) {
      skipHistoricalViewer();
    } else if (!metadataPending) {
      const settlement =
        documentLinkOrigin &&
        settleDocumentLink(navigation.getState(), documentLinkOrigin, directoryPath !== null);
      if (documentLinkOrigin && !settlement) return;
      if (directoryPath !== null) {
        if (historical) navigation.setParams({ fileOpened: undefined });
        fileViewerStore.updateTabs(viewerScope, (current) => closeFile(current, relativePath));
      } else {
        fileViewerStore.updateTabs(viewerScope, () => next, true);
        if (!historical && !settlement) navigation.setParams({ fileOpened: true });
      }
      if (settlement) navigation.dispatch(settlement);
    }
  }, [
    ready,
    preferencesReady,
    preferenceKey,
    initialMode,
    focused,
    metadataPending,
    directoryPath,
    documentLinkOrigin,
    viewerScope,
    relativePath,
    navigation,
    historical,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clear the route request after the viewer mounts. Its opening retains the target for this visit.
  useLayoutEffect(() => {
    if (
      !ready ||
      !preferencesReady ||
      !focused ||
      !hasTab ||
      closedHistoricalTab ||
      metadataPending ||
      directoryPath !== null ||
      relativePath === null ||
      waitingForPosition ||
      targetLine === null ||
      fileContents === null ||
      consumedRequest.current === opening.request
    )
      return;
    consumedRequest.current = opening.request;
    fileViewerStore.updateTab(viewerScope, relativePath, (current) => ({
      ...current,
      position: { line: targetLine, offset: 0 },
    }));
    navigation.setParams({ line: undefined, lineRequest: undefined });
  }, [
    ready,
    preferencesReady,
    focused,
    hasTab,
    closedHistoricalTab,
    metadataPending,
    directoryPath,
    relativePath,
    waitingForPosition,
    targetLine,
    opening.request,
    consumedRequest,
    fileContents,
    viewerScope,
    navigation,
  ]);
  const mediaSource: MediaActionsSource | undefined =
    environmentId !== null &&
    relativePath !== null &&
    assetPreview.resource !== null &&
    "path" in assetPreview.resource &&
    typeof assetPreview.resource.path === "string" &&
    (isImageFile || isVideoFile)
      ? {
          reference: mediaFileReference(assetPreview.resource.path, cwd),
          name: basename(relativePath),
          mimeType:
            mediaMimeTypeFromExtension(relativePath.slice(relativePath.lastIndexOf("."))) ??
            "application/octet-stream",
          environmentId,
          ...(threadId === null ? {} : { threadId }),
          resource: assetPreview.resource,
        }
      : undefined;
  const mediaActions = useMediaActions(mediaSource);
  const videoSource: MediaVideoPreviewSource | null =
    environmentId !== null &&
    relativePath !== null &&
    (assetPreview.resource?._tag === "media-file" ||
      assetPreview.resource?._tag === "draft-workspace-file")
      ? {
          type: "media",
          environmentId,
          resource: assetPreview.resource,
          name: basename(relativePath),
          mimeType: videoMimeType({ name: relativePath, mimeType: "" }) ?? "video/mp4",
          actionsSource: mediaSource,
        }
      : null;
  const previewUri =
    assetPreviewUri === null || previewRevision === 0
      ? assetPreviewUri
      : `${assetPreviewUri}${assetPreviewUri.includes("?") ? "&" : "?"}revision=${previewRevision}`;
  // Remounting the preview after a re-mint is what makes a failed asset URL retryable.
  const handleRetryPreview = () => {
    void assetPreview.refresh().finally(() => setPreviewRevision((current) => current + 1));
  };
  const storedDraft = editIndex.draft;
  const sourceText =
    storedDraft?.text ?? fileContents ?? (editorActive ? editSession.initial.text : null);
  const unifiedSource =
    supportsSourceEditor &&
    canReadFiles &&
    directoryPath === null &&
    resolvedActiveMode === "source" &&
    viewerScope !== null &&
    hasTab &&
    (!waitingForPosition || editorActive) &&
    (editorActive ||
      storedDraft !== undefined ||
      (!fileTruncated &&
        (fileData?.byteLength ?? metadata.data?.byteLength ?? Infinity) <=
          PROJECT_EDIT_FILE_MAX_BYTES)) &&
    sourceText !== null;
  const canSelectText =
    !unifiedSource &&
    resolvedActiveMode === "source" &&
    fileContents !== null &&
    fileContents.length <= 1024 * 1024;
  const selectingText =
    canSelectText && textSelection !== null && textSelection.path === relativePath;
  const afterEditorInput = (next: () => void) => {
    const editor = editorActive ? editorRef.current : null;
    if (editor) editor.finishInput(next);
    else next();
  };
  usePreventRemove(focused && (selectingText || editorActive), ({ data }) => {
    afterEditorInput(() => {
      setTextSelection(null);
      setEditSession(null);
      if (
        "closingFileTab" in data.action ||
        "leavingFiles" in data.action ||
        (data.action.type !== "GO_BACK" && data.action.type !== "POP")
      ) {
        navigation.dispatch(data.action);
      }
    });
  });
  const beginSelection = (line?: number) => {
    if (!canSelectText || relativePath === null) return;
    captureBeforeAction(() => {
      setOpening((current) => ({ ...current, revealLine: null }));
      setTextSelection(
        selectingText ? null : { path: relativePath, ...(line === undefined ? {} : { line }) },
      );
    });
  };
  const base =
    canReadFiles && directoryPath === null && !isVideoFile && !isAudioFile && !isImageFile
      ? fileEditBase(fileData)
      : null;
  const beginEdit = () => {
    if (editTarget === null || editKey === null || !canReadFiles) return;
    if (editIndex.status === "unavailable") {
      void fileEditDraftStore.hydrate();
      Dialog.alert(gt`Could not load local file drafts`, gt`Please try again.`);
      return;
    }
    const draft = fileEditDraftStore.get(editKey);
    if (!draft && (!base || !canWrite)) return;
    if (!draft && editIndex.count >= FILE_EDIT_DRAFT_LIMIT) {
      Dialog.alert(
        gt`Too many unsaved file drafts`,
        gt`Save or discard another draft before editing this file.`,
      );
      return;
    }
    captureBeforeAction(() => {
      setTextSelection(null);
      if (supportsSourceEditor && resolvedActiveMode !== "source" && directoryPath === null) {
        setOpening((current) => ({ ...current, forceSource: true }));
      }
      const line =
        targetLine ??
        fileViewerStore.tabs(viewerScope).tabs.find((item) => item.path === relativePath)?.position
          ?.line ??
        1;
      const initial =
        fileEditDraftStore.get(editKey) ??
        (base
          ? {
              target: editTarget,
              base,
              text: base.original,
              caret: fileEditCaretForLine(base.original, line),
            }
          : null);
      if (initial) setEditSession({ initial, lease: fileEditDraftStore.claim(editTarget) });
    });
  };
  const canQuoteLines =
    threadId !== null &&
    resolvedActiveMode === "source" &&
    relativePath !== null &&
    fileContents !== null &&
    !selectingText &&
    !editorActive;
  const sourceCommentData = (() => {
    if (!canQuoteLines || relativePath === null || fileContents === null) {
      return {
        commentTargetsByRowId: new Map(),
        rowIdByCommentLineId: new Map(),
      };
    }
    return buildNativeSourceCommentData(
      relativePath,
      prepareSourceFileDocument(fileContents).lines,
    );
  })();
  const fileSelectionSection =
    canQuoteLines && relativePath !== null && fileContents !== null
      ? {
          id: `file:${relativePath}`,
          title: FILE_COMMENT_SECTION_TITLE,
          diff: fileContents,
        }
      : null;
  const [quotedToastCount, setQuotedToastCount] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-dismisses the quote confirmation toast after a short delay
  useEffect(() => {
    if (quotedToastCount === 0) return;
    const timer = setTimeout(() => setQuotedToastCount(0), 2200);
    return () => clearTimeout(timer);
  }, [quotedToastCount]);
  const commentSelection = useReviewCommentSelectionController({
    environmentId: environmentId ?? undefined,
    threadId: threadId ?? undefined,
    selectedSection: fileSelectionSection,
    nativeReviewDiffData: sourceCommentData,
    selectionMode: "file",
    onQuoted: () => setQuotedToastCount((count) => count + 1),
  });

  const retargetViewer = (
    path: string,
    line?: number,
    drill = false,
    origin?: FileViewerRouteParams["documentLinkOrigin"],
  ) => {
    if (cwd === null || environmentId === null) return;
    setTextSelection(null);
    setEditSession(null);
    navigation.dispatch(
      fileViewerDestination({
        environmentId,
        threadId,
        cwd,
        projectName,
        composerDraftKey: params.composerDraftKey,
        path,
        line,
        lineRequest: line === undefined ? undefined : currentActionId(),
        drill,
        documentLinkOrigin: origin,
      }),
    );
  };
  const navigateToFile = (
    path: string,
    line?: number,
    drill = false,
    origin?: FileViewerRouteParams["documentLinkOrigin"],
  ) => {
    if (path === relativePath && line === undefined && !drill) return;
    afterEditorInput(() => captureBeforeAction(() => retargetViewer(path, line, drill, origin)));
  };
  const handleSelectFile = (path: string) => {
    const hostPath = directoryPath === null ? null : resolveWorkspaceFilePath(directoryPath, path);
    // A tree entry is already workspace-relative; resolving `~/` here would read it as home.
    navigateToFile(
      projectPanelPath(
        hostPath === null ? path : (resolveWorkspaceRelativeFilePath(cwd, hostPath) ?? hostPath),
      ),
      undefined,
      directoryPath !== null,
    );
  };
  const handleOpenDocumentLink = (absolutePath: string, line?: number) => {
    if (environmentId === null || cwd === null || !navigation.isFocused()) return;
    const relative = resolveWorkspaceRelativeFilePath(cwd, absolutePath);
    const path = relative === null ? absolutePath : projectPanelPath(relative);
    const atom = projectEnvironment.fileMetadata({
      environmentId,
      input: { path: resolveWorkspaceFilePath(cwd, path) },
    });
    const cached: Option.Option<Atom.Type<typeof atom>> | undefined = appAtomRegistry
      .getNodes()
      .get(atom)
      ?.valueOption();
    const cachedKind =
      cached && Option.isSome(cached)
        ? AsyncResult.getOrElse(cached.value, () => null)?.kind
        : undefined;
    const listings = fileViewerStore.tree(treeScope(environmentId, cwd)).listings;
    const parent = relative?.slice(0, Math.max(0, relative.lastIndexOf("/"))) ?? "";
    const directoryEntries =
      parent === "" ? listings.rootListing?.value.entries : listings.entries.get(parent);
    const listedKind =
      directoryEntries?.find((entry) => entry.path === relative)?.kind ??
      listings.discoveries.get(relative ?? absolutePath)?.kind;
    const knownKind = cachedKind ?? listedKind;
    const drill = documentLinkDrillsIn(absolutePath, knownKind);
    const { documentLinkOrigin: _, ...origin } = params;
    navigateToFile(path, line, drill, !drill && knownKind === undefined ? origin : undefined);
  };
  const openDraft = (path: string) => (path === relativePath ? beginEdit() : navigateToFile(path));
  const drafts = useWorkspaceFileDraftsMenu(
    environmentId,
    cwd,
    canReadFiles && directoryPath !== null,
    openDraft,
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const layout = props.layout;
  const view = layout?.view;
  const usesPicker = view === "chat" || view === "fullscreen" || props.coversInspector === true;
  const openPicker = () => afterEditorInput(() => setPickerOpen(true));
  const hasFileInspector =
    !usesPicker && threadId !== null && environmentId !== null && cwd !== null;
  const expand = () =>
    afterEditorInput(() =>
      captureBeforeAction(() => layout?.setView(view === "chat" ? "expanded" : "fullscreen")),
    );
  const collapseOrLeave = () =>
    afterEditorInput(() =>
      captureBeforeAction(() => {
        if (layout) layout.setView(view === "fullscreen" ? "expanded" : "chat");
        else leaveViewer();
      }),
    );
  const renderInspector = () => {
    if (environmentId === null || cwd === null) return null;
    return (
      <ThreadFileNavigatorPane
        cwd={directoryPath ?? cwd}
        environmentId={environmentId}
        projectName={directoryPath ?? projectName}
        workspaceDrafts={{ cwd, open: openDraft }}
        viewerScope={viewerScope ?? undefined}
        composerDraftKey={composerDraftKey}
        selectedPath={directoryPath === null ? undefined : directorySelection}
        displayedFile={
          directoryPath === null && relativePath !== null
            ? { path: relativePath, close: () => afterEditorInput(closeActiveTab) }
            : undefined
        }
        onSelectOpenFile={navigateToFile}
        onSelectFile={handleSelectFile}
      />
    );
  };
  const filesPane = {
    active: "files",
    resetKeys: [threadId, cwd],
    panes: [{ key: "files", render: renderInspector }],
  };
  // Beside the viewer, the main pane owns the layout controls. Full screen lists the pane too, so
  // the column still shows it while sliding away.
  const filesBesideViewer = {
    ...filesPane,
    panes: [
      {
        key: "files",
        render: () => (
          <InspectorCloseContext value={false}>{renderInspector()}</InspectorCloseContext>
        ),
      },
    ],
  };
  const withInspector = (content: ReactNode) => (
    <>
      {props.leaving ? null : view === "fullscreen" ? (
        <Inspector
          content={{ ...filesBesideViewer, presentation: { mode: view, onOpen: openPicker } }}
        />
      ) : view === "expanded" ? (
        <Inspector
          content={{ ...filesBesideViewer, presentation: { mode: view, onHide: expand } }}
        />
      ) : hasFileInspector ? (
        <Inspector content={filesPane} />
      ) : null}
      {usesPicker && !props.leaving ? (
        <WorkspaceInspectorSheet
          open={pickerOpen}
          onClose={() => setPickerOpen(false)}
          content={filesPane}
        />
      ) : null}
      {content}
    </>
  );

  const handleBack = () => {
    if (selectingText) setTextSelection(null);
    else if (view === "expanded" || view === "fullscreen") collapseOrLeave();
    else captureBeforeAction(leaveViewer);
  };
  const stillViewingFile = () => {
    const state = navigation.getState();
    const active = state.routes[state.index];
    if (!navigation.isFocused() || active?.key !== route.key || active.name !== route.name)
      return false;
    const target = active.params as FileViewerRouteParams | undefined;
    return (
      firstRouteParam(target?.environmentId) === firstRouteParam(params.environmentId) &&
      firstRouteParam(target?.threadId) === firstRouteParam(params.threadId) &&
      firstRouteParam(target?.cwd) === firstRouteParam(params.cwd) &&
      normalizeRoutePath(target?.path) === normalizeRoutePath(params.path)
    );
  };
  function closeActiveTab() {
    if (relativePath === null || !stillViewingFile()) return;
    cancelPendingAction();
    setEditSession(null);
    const next = closeFile(fileViewerStore.tabs(viewerScope), relativePath);
    fileViewerStore.updateTabs(viewerScope, () => next);
    if (next.activePath !== null) retargetViewer(next.activePath);
    else if (navigation.canGoBack()) {
      const action = { ...CommonActions.goBack(), closingFileTab: true };
      navigation.dispatch(action);
    } else leaveViewer();
  }
  const handleCloseFile = () => {
    const draft = fileEditDraftStore.get(editKey);
    if (!draft) {
      closeActiveTab();
      return;
    }
    Dialog.alert(gt`Close file with unsaved changes?`, undefined, [
      { text: gt`Cancel`, style: "cancel" },
      { text: gt`Keep draft`, onPress: closeActiveTab },
      {
        text: gt`Discard draft`,
        style: "destructive",
        onPress: () => {
          Dialog.confirm({
            title: gt`Discard the unsaved draft?`,
            confirmText: gt`Discard draft`,
            destructive: true,
            onConfirm: () => {
              if (fileEditDraftStore.discard(draft.target, draft)) closeActiveTab();
            },
          });
        },
      },
    ]);
  };
  const refreshSource = () => {
    setOpening((current) =>
      current.revealLine === null ? current : { ...current, revealLine: null },
    );
    setFileRefreshCount((count) => count + 1);
    return fileQuery.refresh();
  };
  const modeActions = (path: string): AppBarMenu["items"] => {
    if (!canReadFiles || !canPreview || isImageFile || isVideoFile || isAudioFile || isEpubFile)
      return [];
    const table = filePreviewDelimiter({ name: path }) !== null;
    return [
      {
        id: "preview",
        title: table
          ? gt({ context: "file view mode" })`Table`
          : gt({ context: "file view mode" })`Preview`,
        icon: table ? "tablecells" : "eye",
        selected: resolvedActiveMode === "preview",
        onPress: () => setMode("preview"),
      },
      {
        id: "source",
        title: gt({ context: "file view mode, raw source text" })`Source`,
        icon: "doc.text",
        selected: resolvedActiveMode === "source",
        onPress: () => setMode("source"),
      },
    ];
  };
  const fileMenuActions = (() => {
    if (relativePath === null) return [];
    return [
      resolvedActiveMode === "source"
        ? ({
            id: "word-wrap",
            title: appearance.codeWordBreak ? gt`Disable word wrap` : gt`Enable word wrap`,
            icon: "text.alignleft",
            onPress: () =>
              captureBeforeAction(() => {
                setOpening((current) => ({ ...current, revealLine: null }));
                setCodeWordBreak(!appearance.codeWordBreak);
              }),
          } as const)
        : null,
      canReadFiles && (storedDraft || (base !== null && canWrite))
        ? {
            id: "edit-file",
            title: storedDraft ? gt`Resume editing` : gt`Edit file`,
            icon: "pencil",
            onPress: beginEdit,
            disabled: editIndex.status === "loading",
          }
        : null,
      canSelectText
        ? ({
            id: "select-text",
            title: selectingText ? gt`Done selecting` : gt`Select text`,
            icon: "character.cursor.ibeam",
            onPress: () => beginSelection(),
          } as const)
        : null,
      ...(mediaSource
        ? mediaActions.actions
            .filter(({ id }) => id !== "open-file")
            .map((action) => ({
              id: action.id,
              title: action.title,
              icon:
                action.id === "save"
                  ? ("square.and.arrow.up" as const)
                  : action.id === "save-to-library"
                    ? ("tray.and.arrow.down" as const)
                    : ("doc.on.doc" as const),
              transfer: true,
              onPress: action.run,
            }))
        : [
            {
              id: "copy-path",
              title: gt`Copy path`,
              icon: "doc.on.doc",
              transfer: true,
              onPress: () =>
                copyTextWithHaptic(
                  formatFilePathForClipboard(
                    relativePath,
                    resolvePathLinkTarget(relativePath, cwd ?? ""),
                  ),
                ),
            } as const,
          ]),
      unifiedSource
        ? ({
            id: "refresh-source",
            title: gt({ context: "verb, reloads the file" })`Refresh`,
            icon: "arrow.clockwise",
            onPress: () => captureBeforeAction(() => void refreshSource()),
          } as const)
        : null,
      (unifiedSource ? sourceText : fileContents) !== null
        ? ({
            id: "copy-contents",
            title: fileTruncated ? gt`Copy preview` : gt`Copy contents`,
            icon: "doc.on.doc",
            transfer: true,
            onPress: () => {
              const text = unifiedSource ? sourceText : fileContents;
              if (text !== null) return copyTextWithHaptic(text);
            },
          } as const)
        : null,
      // A workspace path is literal: # and ? belong to the file name, not to a URL.
      filePreviewKind({ name: relativePath }) === "pdf" && previewUri !== null
        ? ({
            id: "open-pdf",
            title: gt`Open PDF`,
            icon: "arrow.up.left.and.arrow.down.right",
            onPress: () =>
              setFullScreenPreview({
                kind: "pdf",
                uri: previewUri,
                name: basename(relativePath),
                ...(environmentId !== null && assetPreview.resource !== null
                  ? {
                      actionsSource: {
                        name: basename(relativePath),
                        mimeType: "application/pdf",
                        environmentId,
                        resource: assetPreview.resource,
                      },
                    }
                  : {}),
              }),
          } as const)
        : null,
      isBrowserFile && typeof assetPreviewUri === "string"
        ? ({
            id: "open-browser",
            title: Platform.OS === "ios" ? gt`Open in Safari` : gt`Open in browser`,
            icon: "safari",
            onPress: () => tryOpenExternalUrl(assetPreviewUri, "file-preview"),
          } as const)
        : null,
      resolvedActiveMode === "preview" &&
      (isBrowserFile || isImageFile || isVideoFile || isAudioFile || isEpubFile)
        ? ({
            id: "refresh",
            title: gt({ context: "verb, reloads the file" })`Refresh`,
            icon: "arrow.clockwise",
            onPress: async () => {
              if (
                isVideoFile ||
                isAudioFile ||
                isEpubFile ||
                filePreviewKind({ name: relativePath }) === "pdf"
              )
                await assetPreview.refresh();
              setPreviewRevision((current) => current + 1);
            },
          } as const)
        : null,
      tab
        ? {
            id: "close-file",
            title: gt`Close file`,
            icon: "xmark",
            destructive: true,
            onPress: handleCloseFile,
          }
        : null,
    ].filter((action) => action !== null);
  })();
  const handleCloseOtherFiles = () => {
    if (relativePath !== null)
      fileViewerStore.updateTabs(viewerScope, (current) => closeOtherFiles(current, relativePath));
  };
  const fileHeader = (path: string): FileHeaderProps => ({
    title: basename(path),
    subtitle:
      unifiedSource && storedDraft
        ? gt`Unsaved changes`
        : fileHeaderSubtitle(projectName, projectEntryPath(path)),
    modeActions: modeActions(path),
    hasFileInspector,
    canReadFiles,
    tabs: files.tabs,
    path,
    onSelectTab: (next) => navigateToFile(next),
    onCloseOtherFiles: handleCloseOtherFiles,
    dirtyPaths: new Set(
      canReadFiles && environmentId !== null && cwd !== null
        ? fileEditDraftStore.paths(environmentId, cwd)
        : [],
    ),
    onBack: handleBack,
    onReturnToThread: collapseOrLeave,
    layout: view,
    registerRail: layout?.registerRail,
    onOpenPicker: usesPicker && canReadFiles ? openPicker : undefined,
    onExpand: view === "chat" || view === "expanded" ? expand : undefined,
    actions: fileMenuActions,
  });

  const openingFile = (message: string) => (
    <View className="flex-1 bg-sheet">
      {relativePath === null ? null : <FileHeader {...fileHeader(relativePath)} />}
      <ScreenContent>
        <FileOpening message={message} />
      </ScreenContent>
    </View>
  );

  if (environmentId === null || (threadId !== null && selectedThread === null)) {
    return withInspector(openingFile(gt`Opening file...`));
  }

  if (!canReadFiles) {
    if (fileAccess.isPending) {
      return withInspector(openingFile(gt`Checking file access...`));
    }
    if (relativePath !== null && tab)
      return withInspector(
        <View className="flex-1 bg-sheet">
          <FileHeader {...fileHeader(relativePath)} />
          <ScreenContent>
            <View className="flex-1 items-center justify-center px-6">
              <EmptyState
                title={gt`File unavailable`}
                detail={fileAccess.error ?? gt`This connection cannot read host files.`}
              />
            </View>
          </ScreenContent>
        </View>,
      );
    return withInspector(
      <FilesUnavailable
        detail={fileAccess.error ?? gt`This connection cannot read host files.`}
        onBack={handleBack}
      />,
    );
  }
  if (cwd === null) {
    return withInspector(<FilesUnavailable onBack={handleBack} />);
  }

  if (relativePath === null) {
    return withInspector(
      <FilesUnavailable
        title={gt`File unavailable`}
        detail={gt`This file path is invalid.`}
        onBack={handleBack}
      />,
    );
  }

  if (
    !ready ||
    !preferencesReady ||
    metadataPending ||
    closedHistoricalTab ||
    (directoryPath !== null && documentLinkOrigin)
  ) {
    return withInspector(openingFile(gt`Opening file...`));
  }
  if (editorActive || unifiedSource) {
    return withInspector(
      <FileEditor
        key={openingKey}
        ref={editorRef}
        isActive={stillViewingFile}
        session={editorActive ? editSession : null}
        source={
          unifiedSource
            ? {
                text: sourceText,
                fileContents,
                line: opening.revealLine,
                position: tab?.position,
                captureRef,
                viewerScope,
                focused,
              }
            : undefined
        }
        canWrite={canWrite}
        connected={connected}
        header={fileHeader(relativePath)}
        onLeave={() => setEditSession(null)}
        onSaved={(line, reconciled) => {
          if (reconciled) fileQuery.refresh();
          if (!unifiedSource && stillViewingFile()) {
            fileViewerStore.updateTab(viewerScope, relativePath, (current) => ({
              ...current,
              position: { line, offset: 0, renderer: "source" },
            }));
          }
          setEditSession((current) => (current === editSession ? null : current));
        }}
      />,
    );
  }

  if (directoryPath !== null) {
    return withInspector(
      <View className="flex-1 bg-sheet">
        <FilesBrowserHeader
          projectName={directoryPath}
          showBack={layout !== undefined}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          onRefresh={entriesQuery.refresh}
          onBack={handleBack}
          drafts={drafts}
          action={
            storedDraft
              ? { accessibilityLabel: gt`Resume editing`, icon: "pencil", onPress: beginEdit }
              : undefined
          }
        />
        <ScreenContent avoidsKeyboard>
          <FileTreeBrowser
            key={JSON.stringify([environmentId, directoryPath])}
            revealSelection={entriesQuery.revealSelection}
            ready={entriesQuery.ready}
            anchor={entriesQuery.anchor}
            onAnchorChange={entriesQuery.onAnchorChange}
            expandedPaths={entriesQuery.expandedPaths}
            setExpandedPaths={entriesQuery.setExpandedPaths}
            entries={entriesQuery.entries}
            loadingDirectories={entriesQuery.loadingDirectories}
            onLoadDirectory={entriesQuery.loadDirectory}
            error={entriesQuery.error}
            isPending={entriesQuery.isPending}
            isRefreshing={entriesQuery.isRefreshing}
            searchQuery={searchQuery}
            searchEntries={entriesQuery.searchEntries}
            searchTruncated={entriesQuery.searchTruncated}
            selectedPath={directorySelection}
            selectionViewerKey={viewerScope?.key}
            onRefresh={entriesQuery.refresh}
            onSelectFile={handleSelectFile}
            bottomPadding={bottomInset}
            fileActions={directoryActions}
          />
          <FilesToolbarBottomFade />
        </ScreenContent>
      </View>,
    );
  }

  if (viewerScope === null || !hasTab) {
    return withInspector(openingFile(gt`Opening file...`));
  }

  return withInspector(
    <View className="flex-1 bg-sheet">
      <FileHeader {...fileHeader(relativePath)} />
      <ScreenContent>
        <FileContent
          key={JSON.stringify([
            openingKey,
            resolvedActiveMode,
            resolvedActiveMode === "source" && appearance.codeWordBreak,
            selectingText,
          ])}
          activeMode={resolvedActiveMode}
          cwd={cwd}
          environmentId={environmentId}
          previewUri={previewUri}
          previewFailure={assetPreview._tag === "Failure" ? assetPreview.reason : null}
          onRetryPreview={handleRetryPreview}
          videoSource={videoSource}
          mediaSource={mediaSource}
          resolveVideoUri={assetPreview.refresh}
          previewRevision={previewRevision}
          fileContents={waitingForPosition ? null : fileContents}
          textPending={fileQuery.isPending || fullFile.pending || decodedTextPending}
          fileError={decodedTextPending || waitingForPosition ? null : fileQuery.error}
          initialLine={
            selectingText ? (textSelection.line ?? opening.revealLine) : opening.revealLine
          }
          previewRequest={
            focused && previewRequest?.openingKey === openingKey ? previewRequest.finish : undefined
          }
          position={tab?.position}
          pdfPage={tab?.pdfPage}
          viewerScope={viewerScope}
          focused={focused}
          captureRef={captureRef}
          onOpenFile={handleOpenDocumentLink}
          relativePath={relativePath}
          threadId={threadId}
          truncated={fileTruncated}
          selectable={selectingText}
          selectedRowIds={canQuoteLines ? commentSelection.selectedRowIds : undefined}
          onPressLine={
            canQuoteLines
              ? ({ rowId, gesture }) => commentSelection.pressLine(rowId, gesture)
              : undefined
          }
          onRefresh={async () => {
            await captureRef.current?.()?.catch(() => undefined);
            return refreshSource();
          }}
        />
        {canQuoteLines ? (
          <ReviewSelectionActionBar
            bottomInset={insets.bottom}
            action={commentSelection.selectionAction}
            onClear={commentSelection.clearSelection}
          />
        ) : null}
      </ScreenContent>
      <FilePreviewModal
        source={fullScreenPreview}
        onRequestClose={() => setFullScreenPreview(null)}
      />
      {quotedToastCount > 0 ? (
        <View
          pointerEvents="none"
          className="absolute inset-x-6 z-50"
          style={{ bottom: insets.bottom + 12 }}
        >
          <Toast message={gt`Quoted in draft`} singleLine />
        </View>
      ) : Platform.OS === "ios" && mediaActions.saved ? (
        <View
          pointerEvents="none"
          className="absolute inset-x-6 z-50"
          style={{ bottom: insets.bottom + 12 }}
        >
          <Toast message={gt`Saved to Photos`} singleLine />
        </View>
      ) : null}
    </View>,
  );
}
