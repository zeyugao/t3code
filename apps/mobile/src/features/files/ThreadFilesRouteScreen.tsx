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
  type StaticScreenProps,
} from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { useGT, useMessages } from "gt-react-native";
import {
  type ComponentProps,
  type ReactNode,
  type Ref,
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
import { ProjectReadFileError, type ProjectReadFileResult } from "@t3tools/contracts/project";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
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
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import type { MediaVideoPreviewSource } from "../../lib/videoPreviewSource";
import { useMediaActions } from "../../state/mediaActions";
import { type MediaActionsSource } from "../../lib/mediaActionsSource";
import { useThreadSelection } from "../../state/use-thread-selection";
import { useSelectedThreadWorktree } from "../../state/use-selected-thread-worktree";
import { useFreshAssetUrl, useUnloadedAssetUrl } from "../../state/assets";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentConnection } from "../../state/presentation";
import { projectEnvironment } from "../../state/projects";
import type { AssetUrlFailureReason } from "../../state/asset-url-state";
import {
  Inspector,
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { ThreadRouteScreen } from "../threads/ThreadRouteScreen";
import { FilePreviewLoading, FilePreviewNotice } from "./FilePreviewFeedback";
import { FileMarkdownPreview } from "./FileMarkdownPreview";
import { FileTreeBrowser } from "./FileTreeBrowser";
import { useFileTreeEntries } from "./useFileTreeEntries";
import { preloadWorkspaceFileContents } from "./preload-workspace-file";
import { buildNativeSourceCommentData } from "./nativeSourceFileAdapter";
import { prepareSourceFileDocument } from "./source-file-document";
import { SourceFileSurface } from "./SourceFileSurface";
import { ReviewSelectionActionBar } from "../review/ReviewSheet";
import { useReviewCommentSelectionController } from "../review/useReviewCommentSelectionController";
import { ThreadFileNavigatorPane } from "./thread-file-navigator-pane";
import { AppBar } from "../../components/ui/AppBar";
import { Toast } from "../../components/ui/Toast";
import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  closeFile,
  closeOtherFiles,
  fileTabScope,
  treeScope,
  type FileReadingPosition,
  type FileTab,
  type FileViewMode,
  type ViewerScope,
} from "./file-viewer-state";
import {
  fileViewerStore,
  useActiveFilePath,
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
import { isPdfFile } from "../../lib/filePreview";
import { WorkspaceFileWebPreview } from "./WorkspaceFileWebPreview";
import {
  basename,
  fileHeaderSubtitle,
  fileRoutePathSegments,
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

function FilesBrowserHeader(props: {
  readonly projectName: string;
  readonly searchQuery: string;
  readonly onSearchQueryChange: (query: string) => void;
  readonly onRefresh: () => void;
  readonly onBack: () => void;
}) {
  const gt = useGT();
  return (
    <AppBar
      title={gt({ context: "screen title, workspace files" })`Files`}
      subtitle={props.projectName}
      onBack={props.onBack}
      hideBottomBorder
      matchSearchSurface
      search={{
        value: props.searchQuery,
        onChangeText: props.onSearchQueryChange,
        placeholder: gt`Search files`,
        closeAccessibilityLabel: gt`Close file search`,
        clearAccessibilityLabel: gt`Clear file search`,
      }}
      refresh={{ accessibilityLabel: gt`Refresh files`, onPress: props.onRefresh }}
    />
  );
}

function FileHeader(props: {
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
  readonly actions: ReadonlyArray<{
    readonly id: string;
    readonly title: string;
    readonly icon: string;
    readonly inline: boolean;
    readonly destructive?: boolean;
    readonly onPress: () => unknown;
  }>;
}) {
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
          subtitle: separator === -1 ? "." : entry.slice(0, Math.max(1, separator)),
          selected: props.path === path,
          onPress: () => props.onSelectTab(path),
        };
      }),
      {
        id: "close-other-files",
        items: [
          { id: "close-others", title: gt`Close other files`, onPress: props.onCloseOtherFiles },
        ],
        inline: true,
      },
    ],
  };
  const modes = props.actions.filter(({ inline }) => inline);
  return (
    <AppBar
      title={props.title}
      subtitle={props.subtitle}
      onBack={props.onBack}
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
      actions={
        props.hasFileInspector
          ? [
              {
                accessibilityLabel: panes.auxiliaryPaneVisible
                  ? gt`Hide file navigator`
                  : gt`Show file navigator`,
                icon: "sidebar.right",
                selected: panes.auxiliaryPaneVisible,
                separateBackground: false,
                onPress: toggleAuxiliaryPane,
              },
            ]
          : undefined
      }
      menus={[
        ...(props.tabs.length > 1 ? [tabsMenu] : []),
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

const isProjectReadFileError = Schema.is(ProjectReadFileError);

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

// Android numbered rows are separate text views, so a long-press opens the whole file as one
// selectable text at that line. Back returns to the numbered rows at the same line.
function FileSourceSurface(props: ComponentProps<typeof SourceFileSurface>) {
  const navigation = useNavigation();
  const [selection, setSelection] = useState<{
    readonly line: number;
    readonly active: boolean;
  } | null>(null);
  usePreventRemove(selection?.active === true, ({ data }) => {
    setSelection((value) => value && { ...value, active: false });
    // The re-dispatched action skips this guard, so "Return to chat" still leaves in one tap.
    if (
      "closingFileTab" in data.action ||
      (data.action.type !== "GO_BACK" && data.action.type !== "POP")
    ) {
      navigation.dispatch(data.action);
    }
  });
  return (
    <SourceFileSurface
      {...props}
      initialLine={selection?.active ? selection.line : props.initialLine}
      selectable={props.selectable === true || selection?.active === true}
      onLongPressLine={
        Platform.OS === "android" ? (line) => setSelection({ line, active: true }) : undefined
      }
    />
  );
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
    return <WorkspaceFileWebPreview key={props.previewRevision} uri={file.url} {...loadEvents} />;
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
        <FileSourceSurface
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
  const hasFileInspector = fileInspector.supported && threadId !== null;
  const viewerScope =
    environmentId !== null && cwd !== null ? fileTabScope(environmentId, cwd, threadId) : null;
  const activeFile = useActiveFilePath(viewerScope);
  const activePath = activeFile === null ? null : projectEntryPath(activeFile);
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
    selectedPath: activePath,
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

  const handleSelectFile = (path: string) => {
    if (environmentId === null || cwd === null) {
      return;
    }
    const params = {
      environmentId: String(environmentId),
      ...(threadId === null ? { cwd, projectName } : { threadId: String(threadId) }),
      path: fileRoutePathSegments(projectPanelPath(path)),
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
  const renderInspector = () =>
    environmentId !== null && cwd !== null ? (
      <ThreadFileNavigatorPane
        cwd={cwd}
        environmentId={environmentId}
        projectName={projectName}
        viewerScope={viewerScope ?? undefined}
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
      relativePath: projectPanelPath(relativePath),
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
      <FilesBrowserHeader
        projectName={projectName}
        searchQuery={searchQuery}
        onSearchQueryChange={setSearchQuery}
        onRefresh={entriesQuery.refresh}
        onBack={handleReturnToThread}
      />
      <ScreenContent avoidsKeyboard>
        <FileTreeBrowser
          key={JSON.stringify([environmentId, cwd])}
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
          searchResultPaths={entriesQuery.searchResultPaths}
          searchTruncated={entriesQuery.searchTruncated}
          selectedPath={activePath}
          selectionViewerKey={viewerScope?.key}
          onPreviewFile={handlePreviewFile}
          onRefresh={entriesQuery.refresh}
          onSelectFile={handleSelectFile}
          bottomPadding={bottomInset}
        />
        <FilesToolbarBottomFade />
      </ScreenContent>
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

export function ThreadFileScreen(props: ThreadFileRouteScreenProps) {
  const navigation = useNavigation<NativeStackNavigationProp<ReactNavigation.RootParamList>>();
  const focused = useIsFocused();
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
  const { cwd, environmentId, projectName, relativePath, selectedThread, threadId } =
    useThreadFilesWorkspace(props.route.params);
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
  const targetPath =
    cwd !== null && relativePath !== null ? resolveWorkspaceFilePath(cwd, relativePath) : null;
  const metadata = useEnvironmentQuery(
    canReadFiles && environmentId !== null && targetPath !== null
      ? projectEnvironment.fileMetadata({ environmentId, input: { path: targetPath } })
      : null,
  );
  const metadataPending = !metadata.isSuccess && metadata.error === null;
  const directoryPath = metadata.data?.kind === "directory" ? targetPath : null;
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
    forceSource: targetLine !== null,
    request: 0,
  });
  const nextOpening = advanceFileOpening(opening, relativePath, targetLine, params.lineRequest);
  if (nextOpening !== opening) setOpening(nextOpening);
  const consumedRequest = useRef<number | null>(null);
  const [textSelectionPath, setTextSelectionPath] = useState<string | null>(null);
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
  const activeMode = opening.forceSource ? "source" : (tab?.mode ?? defaultViewMode(relativePath));
  const setMode = (mode: FileViewMode) => {
    if (relativePath === null) return;
    const markdownPreview = mode === "preview" && isMarkdownPreviewFile(relativePath);
    const changesMode = mode !== activeMode || opening.forceSource;
    if (!changesMode && !markdownPreview) return;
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
      if (!changesMode) return;
      setOpening((current) => ({ ...current, forceSource: false }));
      if (mode !== activeMode) setTextSelectionPath(null);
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
      !ready && isBrowserFile && !isPdfFile({ name: relativePath ?? "" })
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
          input: { cwd, relativePath },
        })
      : null,
  );
  const fileData = fileQuery.data as ProjectReadFileResult | null;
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
  // which covers GBK/GB18030; mobile never saves, so the decoded text cannot rewrite the file.
  const needsDecodedText =
    isProjectReadFileError(fileQuery.failure) && fileQuery.failure.failure === "binary_file";
  const decodedTextResource = useMemo<AssetResource | null>(() => {
    if (!needsDecodedText || targetPath === null || relativePath === null) return null;
    if (threadId !== null) {
      return { _tag: "media-file", threadId, path: targetPath, disposition: "attachment" };
    }
    return cwd === null
      ? null
      : { _tag: "draft-workspace-file", cwd, path: relativePath, disposition: "attachment" };
  }, [needsDecodedText, targetPath, relativePath, threadId, cwd]);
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
  const openingLine = targetLine ?? tab?.position?.line;
  const waitingForPosition =
    fullFile.pending &&
    fileTruncated &&
    fileContents !== null &&
    openingLine !== undefined &&
    !containsSourceLine(fileContents, openingLine);
  const leaveViewer = () => {
    if (navigation.canGoBack()) navigation.goBack();
    else if (environmentId !== null && threadId !== null) {
      navigation.dispatch(
        StackActions.replace("Thread", {
          environmentId: String(environmentId),
          threadId: String(threadId),
        }),
      );
    } else if (environmentId !== null && cwd !== null) {
      navigation.dispatch(
        StackActions.replace("NewTaskFiles", { environmentId, cwd, projectName }),
      );
    }
  };
  const skipHistoricalViewer = useEffectEvent(leaveViewer);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- settles document navigation, records file visits, and skips closed entries on Back
  useLayoutEffect(() => {
    if (
      !ready ||
      !focused ||
      !navigation.isFocused() ||
      viewerScope === null ||
      relativePath === null
    )
      return;
    const next = focusFileTab(fileViewerStore.tabs(viewerScope), relativePath, historical);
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
    focused,
    metadataPending,
    directoryPath,
    documentLinkOrigin,
    viewerScope,
    relativePath,
    navigation,
    historical,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consumes a line reveal after the positioned renderer mounts, without replaying it on remount
  useLayoutEffect(() => {
    if (
      !ready ||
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
  const canSelectText =
    resolvedActiveMode === "source" &&
    fileContents !== null &&
    // One selectable view lays out the whole text; past the 1 MB preview that stalls.
    fileContents.length <= 1024 * 1024;
  const selectingText = canSelectText && textSelectionPath === relativePath;
  usePreventRemove(selectingText, ({ data }) => {
    setTextSelectionPath(null);
    // The re-dispatched action skips this guard, so "Return to chat" still leaves in one tap.
    if (data.action.type !== "GO_BACK" && data.action.type !== "POP") {
      navigation.dispatch(data.action);
    }
  });
  const canQuoteLines =
    threadId !== null &&
    resolvedActiveMode === "source" &&
    relativePath !== null &&
    fileContents !== null &&
    !selectingText;
  const sourceCommentData = useMemo(() => {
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
  }, [canQuoteLines, fileContents, relativePath]);
  const fileSelectionSection = useMemo(
    () =>
      canQuoteLines && relativePath !== null && fileContents !== null
        ? {
            id: `file:${relativePath}`,
            title: FILE_COMMENT_SECTION_TITLE,
            diff: fileContents,
          }
        : null,
    [canQuoteLines, fileContents, relativePath],
  );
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
    setTextSelectionPath(null);
    navigation.dispatch(
      fileViewerDestination({
        environmentId,
        threadId,
        cwd,
        projectName,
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
    captureBeforeAction(() => retargetViewer(path, line, drill, origin));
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
  const hasFileInspector = threadId !== null && environmentId !== null && cwd !== null;
  const renderInspector = () =>
    environmentId !== null && cwd !== null ? (
      <ThreadFileNavigatorPane
        cwd={directoryPath ?? cwd}
        environmentId={environmentId}
        projectName={directoryPath ?? projectName}
        viewerScope={viewerScope ?? undefined}
        selectedPath={directoryPath === null ? undefined : directorySelection}
        onSelectFile={handleSelectFile}
      />
    ) : null;
  const inspector = hasFileInspector ? (
    <Inspector
      content={{
        active: "files",
        resetKeys: [threadId, cwd],
        panes: [{ key: "files", render: renderInspector }],
      }}
    />
  ) : null;
  const withInspector = (content: ReactNode) => (
    <>
      {inspector}
      {content}
    </>
  );

  const handleBack = () => captureBeforeAction(leaveViewer);
  const handleCloseFile = () => {
    if (relativePath === null) return;
    cancelPendingAction();
    const next = closeFile(fileViewerStore.tabs(viewerScope), relativePath);
    fileViewerStore.updateTabs(viewerScope, () => next);
    if (next.activePath !== null) retargetViewer(next.activePath);
    else if (navigation.canGoBack()) {
      const action = { ...CommonActions.goBack(), closingFileTab: true };
      navigation.dispatch(action);
    } else leaveViewer();
  };
  const fileMenuActions = (() => {
    if (relativePath === null) return [];
    const canToggleMode = canPreview && !isImageFile && !isVideoFile && !isAudioFile && !isEpubFile;
    return [
      canToggleMode
        ? ({
            id: "preview",
            title: filePreviewDelimiter({ name: relativePath })
              ? gt({ context: "file view mode" })`Table`
              : gt({ context: "file view mode" })`Preview`,
            icon: filePreviewDelimiter({ name: relativePath }) ? "tablecells" : "eye",
            inline: true,
            onPress: () => setMode("preview"),
          } as const)
        : null,
      canToggleMode
        ? ({
            id: "source",
            title: gt({ context: "file view mode, raw source text" })`Source`,
            icon: "doc.text",
            inline: true,
            onPress: () => setMode("source"),
          } as const)
        : null,
      resolvedActiveMode === "source"
        ? ({
            id: "word-wrap",
            title: appearance.codeWordBreak ? gt`Disable word wrap` : gt`Enable word wrap`,
            icon: "text.alignleft",
            inline: false,
            onPress: () => captureBeforeAction(() => setCodeWordBreak(!appearance.codeWordBreak)),
          } as const)
        : null,
      canSelectText
        ? ({
            id: "select-text",
            title: selectingText ? gt`Done selecting` : gt`Select text`,
            icon: "character.cursor.ibeam",
            inline: false,
            onPress: () =>
              captureBeforeAction(() => setTextSelectionPath(selectingText ? null : relativePath)),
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
              inline: false,
              onPress: action.run,
            }))
        : [
            {
              id: "copy-path",
              title: gt`Copy path`,
              icon: "doc.on.doc",
              inline: false,
              onPress: () =>
                copyTextWithHaptic(
                  formatFilePathForClipboard(
                    relativePath,
                    resolvePathLinkTarget(relativePath, cwd ?? ""),
                  ),
                ),
            } as const,
          ]),
      fileContents !== null
        ? ({
            id: "copy-contents",
            title: fileTruncated ? gt`Copy preview` : gt`Copy contents`,
            icon: "doc.on.doc",
            inline: false,
            onPress: () => copyTextWithHaptic(fileContents),
          } as const)
        : null,
      // A workspace path is literal: # and ? belong to the file name, not to a URL.
      filePreviewKind({ name: relativePath }) === "pdf" && previewUri !== null
        ? ({
            id: "open-pdf",
            title: gt`Open PDF`,
            icon: "arrow.up.left.and.arrow.down.right",
            inline: false,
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
            inline: false,
            onPress: () => tryOpenExternalUrl(assetPreviewUri, "file-preview"),
          } as const)
        : null,
      resolvedActiveMode === "preview" &&
      (isBrowserFile || isImageFile || isVideoFile || isAudioFile || isEpubFile)
        ? ({
            id: "refresh",
            title: gt({ context: "verb, reloads the file" })`Refresh`,
            icon: "arrow.clockwise",
            inline: false,
            onPress: async () => {
              if (isVideoFile || isAudioFile || isEpubFile) await assetPreview.refresh();
              setPreviewRevision((current) => current + 1);
            },
          } as const)
        : null,
      tab
        ? {
            id: "close-file",
            title: gt`Close file`,
            icon: "xmark",
            inline: false,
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
  const renderFileHeader = (path: string) => (
    <FileHeader
      title={basename(path)}
      subtitle={fileHeaderSubtitle(projectName, projectEntryPath(path))}
      activeMode={resolvedActiveMode}
      hasFileInspector={hasFileInspector}
      tabs={files.tabs}
      path={path}
      onSelectTab={(next) => navigateToFile(next)}
      onCloseOtherFiles={handleCloseOtherFiles}
      onBack={handleBack}
      onReturnToThread={handleBack}
      actions={fileMenuActions}
    />
  );

  if (environmentId === null || (threadId !== null && selectedThread === null)) {
    return withInspector(
      <LoadingScreen message={gt`Opening file...`} messagePlacement="above-spinner" />,
    );
  }

  if (!canReadFiles) {
    if (fileAccess.isPending) {
      return withInspector(
        <LoadingScreen message={gt`Checking file access...`} messagePlacement="above-spinner" />,
      );
    }
    if (relativePath !== null && tab)
      return withInspector(
        <View className="flex-1 bg-sheet">
          {renderFileHeader(relativePath)}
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
    metadataPending ||
    closedHistoricalTab ||
    (directoryPath !== null && documentLinkOrigin)
  ) {
    return withInspector(
      <LoadingScreen message={gt`Opening file...`} messagePlacement="above-spinner" />,
    );
  }
  if (directoryPath !== null) {
    return withInspector(
      <View className="flex-1 bg-sheet">
        <FilesBrowserHeader
          projectName={directoryPath}
          searchQuery={searchQuery}
          onSearchQueryChange={setSearchQuery}
          onRefresh={entriesQuery.refresh}
          onBack={handleBack}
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
            searchResultPaths={entriesQuery.searchResultPaths}
            searchTruncated={entriesQuery.searchTruncated}
            selectedPath={directorySelection}
            selectionViewerKey={viewerScope?.key}
            onRefresh={entriesQuery.refresh}
            onSelectFile={handleSelectFile}
            bottomPadding={bottomInset}
          />
          <FilesToolbarBottomFade />
        </ScreenContent>
      </View>,
    );
  }

  if (viewerScope === null || !hasTab) {
    return withInspector(
      <LoadingScreen message={gt`Opening file...`} messagePlacement="above-spinner" />,
    );
  }

  return withInspector(
    <View className="flex-1 bg-sheet">
      {renderFileHeader(relativePath)}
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
          initialLine={targetLine}
          previewRequest={
            focused && previewRequest?.openingKey === openingKey ? previewRequest.finish : undefined
          }
          position={tab?.position}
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
            setFileRefreshCount((count) => count + 1);
            return fileQuery.refresh();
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
