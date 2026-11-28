import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { resolveMobileMarkdownMediaSource } from "../../lib/markdownMediaSource";
import { getBrowseDirectoryPath } from "@t3tools/client-runtime/state/projects";
import { maskMarkdownFrontmatter } from "@t3tools/shared/markdownFrontmatter";
import { useGT } from "gt-react-native";
import {
  useEffect,
  useState,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type Ref,
} from "react";
import { StackActions, useNavigation } from "@react-navigation/native";
import { Platform, View } from "react-native";
import { LegendList } from "@legendapp/list/react-native";
import {
  splitMarkdown,
  withMarkdownDefinitions,
  type MarkdownSplit,
} from "@t3tools/shared/markdownChunks";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { RefreshControl } from "../../components/ui/RefreshControl";

import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { resolveNativeMarkdownTypography } from "../../lib/appearancePreferences";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import {
  ThreadMarkdownImage,
  ThreadMarkdownImageView,
  ThreadMarkdownImageUnavailable,
} from "../threads/ThreadMarkdownImage";
import { ThreadMarkdownVideo } from "../threads/ThreadMarkdownVideo";
import { markdownFileEmbedLabel, resolveMarkdownMediaPreview } from "../../lib/markdownMedia";
import {
  normalizeNativeMarkdownUrl,
  resolveMarkdownLinkPresentation,
} from "../../lib/markdownLinks";
import { AppText as Text } from "../../components/ui/AppText";
import { VideoPreviewModal, type VideoPreviewSource } from "../../components/ui/VideoPreviewModal";
import { FilePreviewModal, type FilePreviewSource } from "../../components/ui/FilePreviewModal";
import { useMarkdownImageSource } from "../../native/useMarkdownImageSource";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import {
  SelectableMarkdownText,
  type MarkdownImageRenderer,
  type NativeMarkdownTextStyle,
} from "../../native/SelectableMarkdownText";
import {
  fileRoutePathSegments,
  resolveMarkdownFileLinkPath,
  resolveWorkspaceFilePath,
} from "./filePath";
import { FilePreviewLoading } from "./FilePreviewFeedback";
import { SourceFileSurface } from "./SourceFileSurface";
import { appAtomRegistry } from "../../state/atom-registry";
import { serverEnvironment } from "../../state/server";
import type { FileReadingPosition } from "./file-viewer-state";
import {
  locateMarkdownPieces,
  markdownScrollIndex,
  type FileScrollCapture,
  type LocatedMarkdownPiece,
} from "./file-reading-position";
import { useBarOverlap, useContentBottomInset } from "../../components/ui/useBarInset";
import { useLegendScrollAnchor } from "./use-legend-scroll-anchor";

interface MarkdownPreviewStyles {
  readonly nativeTextStyle: NativeMarkdownTextStyle;
}

export function useMarkdownPreviewStyles(): MarkdownPreviewStyles {
  const { appearance, fontFamilies, monoFontFamily } = useAppearancePreferences();
  const nativeMarkdownTypography = resolveNativeMarkdownTypography(appearance.baseFontSize);
  const theme = useUniwindTheme();
  const body = theme["--color-md-body"];
  const strong = theme["--color-md-strong"];
  const link = theme["--color-md-link"];
  const blockquoteBorder = theme["--color-md-blockquote-border"];
  const codeBackground = theme["--color-md-code-bg"];
  const codeText = theme["--color-md-code-text"];
  const horizontalRule = theme["--color-md-hr"];
  const regularFontFamily = fontFamilies.regular;
  const boldFontFamily = fontFamilies.bold;

  return {
    nativeTextStyle: {
      color: body,
      strongColor: strong,
      mutedColor: body,
      linkColor: link,
      inlineCodeColor: codeText,
      codeColor: codeText,
      codeBackgroundColor: codeBackground,
      codeBlockBackgroundColor: codeBackground,
      fileTextColor: codeText,
      quoteMarkerColor: blockquoteBorder,
      dividerColor: horizontalRule,
      fontSize: nativeMarkdownTypography.fontSize,
      lineHeight: nativeMarkdownTypography.lineHeight,
      headingFontSizes: nativeMarkdownTypography.headingFontSizes,
      fontFamily: regularFontFamily,
      headingFontFamily: boldFontFamily,
      boldFontFamily,
      monoFontFamily,
    },
  };
}

const SPLIT_SLICE_MS = 24;

/** The file's pieces so far. Splitting megabytes takes seconds here, so later ones follow in slices. */
function useMarkdownSplit(markdown: string) {
  const [current, setCurrent] = useState(() => ({
    markdown,
    split: splitMarkdown(markdown, { budgetMs: SPLIT_SLICE_MS }),
  }));
  let { split } = current;
  if (current.markdown !== markdown) {
    split = splitMarkdown(markdown, { budgetMs: SPLIT_SLICE_MS });
    setCurrent({ markdown, split });
  }
  const pending = !split.tooLarge && split.end < markdown.length;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- goes on splitting on a timer, so touches are handled between slices
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(() =>
      setCurrent({
        markdown,
        split: splitMarkdown(markdown, { previous: split, budgetMs: SPLIT_SLICE_MS }),
      }),
    );
    return () => clearTimeout(timer);
  }, [markdown, split, pending]);
  return { split, pending };
}

interface MarkdownDocument {
  readonly markdown: string;
  readonly split: MarkdownSplit;
  readonly rows: readonly LocatedMarkdownPiece[];
}

/**
 * The document to show, or null until its pieces fill the screen from `openingLine` on, so the list
 * can scroll there. A refreshed file replaces the one on screen only once it is whole, so the row
 * being read can be found in it.
 */
function useMarkdownDocument(markdown: string, openingLine: number): MarkdownDocument | null {
  const { split, pending } = useMarkdownSplit(
    maskMarkdownFrontmatter(markdown).replace(/\r(?!\n)/g, "\n"),
  );
  const [shown, setShown] = useState<MarkdownDocument | null>(null);
  const isShown = shown?.markdown === markdown;
  if (shown?.split !== split || !isShown) {
    const rows = locateMarkdownPieces(split.pieces);
    // A piece fills about one screen, less on a large one.
    const reached = (rows.at(-2)?.line ?? 0) > openingLine;
    if (!pending || isShown || (shown === null && reached)) setShown({ markdown, split, rows });
  }
  return shown;
}

interface FileMarkdownPreviewProps {
  readonly cwd: string;
  readonly captured?: boolean;
  readonly environmentId: EnvironmentId;
  readonly markdown: string;
  readonly relativePath: string;
  readonly headerInsetTop?: number;
  readonly threadId: ThreadId | null;
  readonly onRefresh?: () => Promise<void> | void;
  readonly onOpenFile?: (absolutePath: string, line?: number) => void;
  readonly previewRequest?: () => void;
  readonly position?: FileReadingPosition;
  readonly onPositionChange?: (position: FileReadingPosition) => void;
  readonly captureRef?: Ref<FileScrollCapture>;
}

export function FileMarkdownPreview(props: FileMarkdownPreviewProps) {
  const gt = useGT();
  const document = useMarkdownDocument(props.markdown, props.position?.line ?? 1);
  if (document === null) return <FilePreviewLoading message={gt`Loading file...`} />;
  return <MarkdownDocumentPreview {...props} document={document} />;
}

function MarkdownDocumentPreview(
  props: FileMarkdownPreviewProps & { readonly document: MarkdownDocument },
) {
  const navigation = useNavigation();
  const gt = useGT();
  const [expandedFile, setExpandedFile] = useState<FilePreviewSource | null>(null);
  const [expandedVideo, setExpandedVideo] = useState<VideoPreviewSource | null>(null);
  const markdownDirectory = getBrowseDirectoryPath(
    resolveWorkspaceFilePath(props.cwd, props.relativePath),
  );
  const renderImage: MarkdownImageRenderer = (image) => {
    const media = resolveMobileMarkdownMediaSource(image.href, {
      threadId: props.threadId ?? undefined,
      workspaceRoot: markdownDirectory,
      imageEmbed: true,
    });
    const preview = resolveMarkdownMediaPreview(image.href, {
      environmentId: props.environmentId,
      threadId: props.threadId ?? undefined,
      workspaceRoot: markdownDirectory,
      captured: props.captured,
      imageEmbed: true,
    });
    const fileLink = resolveMarkdownLinkPresentation(image.href);
    if (
      (preview && preview.kind !== "image" && preview.kind !== "video") ||
      (!props.captured && fileLink.kind === "file" && fileLink.line !== undefined)
    ) {
      const name =
        preview?.source.name ?? (fileLink.kind === "file" ? fileLink.label : gt`Open file`);
      return (
        <Text
          accessibilityRole="link"
          accessibilityLabel={gt`Open ${{ name }}`}
          onPress={() => openMedia(image.href, true)}
          style={{ color: styles.nativeTextStyle.linkColor }}
        >
          {name}
        </Text>
      );
    }
    if (media?.access === "direct") {
      if (media.kind === "video") {
        return (
          <ThreadMarkdownVideo
            source={{
              type: "media",
              name: media.name,
              mimeType: media.mimeType,
              uri: normalizeNativeMarkdownUrl(media.uri),
              actionsSource: preview?.source.actionsSource,
            }}
            thumbnailVisible
          />
        );
      }
      return (
        <ThreadMarkdownImageView
          uri={normalizeNativeMarkdownUrl(media.uri)}
          sourceKey={media.uri}
          unavailable={false}
          alt={image.alt}
          format={media.mimeType === "image/svg+xml" ? "svg" : undefined}
          actionsSource={preview?.source.actionsSource}
          onPressPreview={setExpandedFile}
        />
      );
    }
    if (props.captured || media === null || media.access === "unavailable") {
      return <ThreadMarkdownImageUnavailable alt={image.alt} />;
    }
    if (media.kind === "video") {
      return preview?.kind === "video" ? (
        <ThreadMarkdownVideo source={preview.source} thumbnailVisible />
      ) : (
        <ThreadMarkdownImageUnavailable alt={image.alt} />
      );
    }
    return (
      <ThreadMarkdownImage
        environmentId={props.environmentId}
        resource={media.resource}
        alt={image.alt}
        srcFragment={media.srcFragment}
        actionsSource={preview?.source.actionsSource}
        onPressPreview={setExpandedFile}
      />
    );
  };
  const styles = useMarkdownPreviewStyles();
  const resolveImageSource = useMarkdownImageSource({
    environmentId: props.environmentId,
    threadId: props.threadId,
    workspaceRoot: markdownDirectory,
    captured: props.captured,
  });
  const openMedia = (href: string, imageEmbed = false) => {
    const media = resolveMarkdownMediaPreview(href, {
      environmentId: props.environmentId,
      threadId: props.threadId ?? undefined,
      workspaceRoot: markdownDirectory,
      captured: props.captured,
      imageEmbed,
    });
    if (!media || media.kind === "file") {
      const fileLink = resolveMarkdownLinkPresentation(href);
      if (props.captured || fileLink.kind !== "file") return false;
      const target = resolveMarkdownFileLinkPath(
        props.cwd,
        markdownDirectory,
        fileLink.path,
        appAtomRegistry.get(serverEnvironment.configValueAtom(props.environmentId))?.homeDirectory,
      );
      if (target === null) return false;
      if (props.onOpenFile) {
        props.onOpenFile(target, fileLink.line);
        return true;
      }
      const params = {
        environmentId: String(props.environmentId),
        path: fileRoutePathSegments(target),
        ...(fileLink.line ? { line: String(fileLink.line) } : {}),
      };
      if (props.threadId) {
        navigation.navigate("ThreadFile", { ...params, threadId: String(props.threadId) });
      } else {
        navigation.dispatch(StackActions.push("NewTaskFile", { ...params, cwd: props.cwd }));
      }
      return true;
    }
    if (media.kind === "video") setExpandedVideo(media.source);
    else setExpandedFile(media.source);
    return true;
  };
  const onImagePress = (href: string) => {
    openMedia(href, true);
  };
  const onLinkPress = (href: string) => {
    if (!openMedia(href)) void tryOpenWebLink(href, "markdown-link");
  };

  const renderMarkdown = (markdown: string) => (
    <SelectableMarkdownText
      markdown={markdown}
      fileEmbedLabel={(href) =>
        markdownFileEmbedLabel(
          href,
          {
            environmentId: props.environmentId,
            threadId: props.threadId ?? undefined,
            workspaceRoot: markdownDirectory,
            captured: props.captured,
          },
          false,
        )
      }
      onLinkPress={onLinkPress}
      renderImage={renderImage}
      resolveImageSource={resolveImageSource}
      onImagePress={onImagePress}
      textStyle={styles.nativeTextStyle}
    />
  );
  const modals = (
    <>
      <FilePreviewModal source={expandedFile} onRequestClose={() => setExpandedFile(null)} />
      <VideoPreviewModal source={expandedVideo} onRequestClose={() => setExpandedVideo(null)} />
    </>
  );
  const { document, position, previewRequest, onPositionChange } = props;
  const { rows } = document;
  const oversized = document.split.tooLarge;
  const tracksPosition = position !== undefined || onPositionChange !== undefined;
  const [presentation, setPresentation] = useState<{
    previewRequest: typeof previewRequest;
    source: boolean;
    opening: FileReadingPosition | undefined;
    handoff?: { anchor: FileReadingPosition; priorPosition: FileReadingPosition | undefined };
  }>(() => ({
    previewRequest,
    source: oversized || (!previewRequest && position?.renderer === "source"),
    opening: previewRequest && !oversized ? prepareMarkdownOpening(position, rows) : undefined,
  }));
  const statelessFallback = oversized && !tracksPosition;
  if (
    presentation.previewRequest !== previewRequest ||
    (statelessFallback && !presentation.source)
  ) {
    // A refresh can finish while the source reader is still moving beyond its saved anchor.
    const switchToPreview =
      previewRequest &&
      previewRequest !== presentation.previewRequest &&
      presentation.source &&
      !oversized;
    setPresentation({
      previewRequest,
      source: statelessFallback || (presentation.source && !switchToPreview),
      opening: switchToPreview ? prepareMarkdownOpening(position, rows) : presentation.opening,
      handoff: switchToPreview ? undefined : presentation.handoff,
    });
  }
  const committedOpening = useRef<FileReadingPosition>(undefined);
  const commitOpening = useEffectEvent((anchor: FileReadingPosition | undefined) => {
    if (!anchor || committedOpening.current === anchor) return;
    committedOpening.current = anchor;
    onPositionChange?.(anchor);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists the positioned preview after the tab's layout effect has bound its writer
  useEffect(() => {
    if (!previewRequest) return;
    commitOpening(presentation.opening);
    previewRequest();
  }, [previewRequest, presentation.opening]);
  if (presentation.source) {
    const handoff = presentation.handoff;
    // A later saved position takes precedence if the source renderer remounts.
    const sourceOpening = handoff && handoff.priorPosition === position ? handoff.anchor : position;
    return (
      <SourceFileSurface
        contents={props.markdown}
        path={props.relativePath}
        headerInsetTop={props.headerInsetTop}
        position={
          sourceOpening?.renderer === "markdown"
            ? { line: sourceOpening.line, offset: 0 }
            : sourceOpening
        }
        onPositionChange={
          onPositionChange &&
          ((anchor) => {
            // Native detach can deliver a delayed source sample after Preview committed.
            if (committedOpening.current !== presentation.opening) return;
            // A native snapshot after opening source can repeat the translated Markdown anchor.
            if (
              sourceOpening?.renderer === "markdown" &&
              anchor.line === sourceOpening.line &&
              anchor.offset === 0
            )
              return;
            onPositionChange({ ...anchor, renderer: "source" });
          })
        }
        captureRef={props.captureRef}
        onRefresh={props.onRefresh}
      />
    );
  }
  return (
    <View className="flex-1 bg-sheet">
      <MarkdownPieceList
        document={document}
        onSourceFallback={(anchor) =>
          setPresentation({
            ...presentation,
            source: true,
            handoff: anchor && { anchor, priorPosition: position },
          })
        }
        lineHeight={styles.nativeTextStyle.lineHeight}
        renderMarkdown={renderMarkdown}
        headerInsetTop={props.headerInsetTop}
        position={presentation.opening ?? position}
        onPositionChange={props.onPositionChange}
        captureRef={props.captureRef}
        onRefresh={props.onRefresh}
      />
      {modals}
    </View>
  );
}

const PIECE_SEPARATOR_SIZE = 20;
const MARKDOWN_VERTICAL_PADDING = 18;

function prepareMarkdownOpening(
  position: FileReadingPosition | undefined,
  rows: readonly LocatedMarkdownPiece[],
): FileReadingPosition {
  const { index, viewOffset } = markdownScrollIndex(
    position ?? { line: 1, offset: -MARKDOWN_VERTICAL_PADDING },
    rows,
  );
  return { line: rows[index]!.line, offset: -viewOffset || 0, renderer: "markdown" };
}

function MarkdownPieceList(props: {
  readonly document: MarkdownDocument;
  readonly onSourceFallback: (anchor: FileReadingPosition | undefined) => void;
  readonly lineHeight: number;
  readonly renderMarkdown: (markdown: string) => ReactNode;
  readonly headerInsetTop?: number;
  readonly position?: FileReadingPosition;
  readonly onPositionChange?: (position: FileReadingPosition) => void;
  readonly captureRef?: Ref<FileScrollCapture>;
  readonly onRefresh?: () => Promise<void> | void;
}) {
  const { document, onRefresh, onPositionChange } = props;
  const barOverlap = useBarOverlap();
  const bottomInset = useContentBottomInset();
  const usesAutomaticInsets = Platform.OS === "ios";
  const topInset = props.headerInsetTop ?? barOverlap;
  const automaticBottomInset = usesAutomaticInsets ? bottomInset : undefined;
  // The parent can remove the partial-file banner before we sample the old rows.
  const [displayed, setDisplayed] = useState({ document, topInset, automaticBottomInset });
  const rowsChanged = displayed.document.markdown !== document.markdown;
  // A block found too large later in the file also leaves for the source reader.
  const { tooLarge } = document.split;
  if (
    !rowsChanged &&
    !tooLarge &&
    (displayed.document !== document ||
      displayed.topInset !== topInset ||
      displayed.automaticBottomInset !== automaticBottomInset)
  ) {
    setDisplayed({ document, topInset, automaticBottomInset });
  }
  const {
    rows: pieces,
    split: { definitions },
  } = displayed.document;
  const keyForPiece = (piece: LocatedMarkdownPiece) => String(piece.line);
  const [initialScrollIndex] = useState(
    () => props.position && markdownScrollIndex(props.position, pieces),
  );
  const toPosition = ({ key, offset }: { key: string; offset: number }) => ({
    line: Number(key),
    offset,
    renderer: "markdown" as const,
  });
  const { attachList, captureIfScrolling, readAnchor, holdVisibleContent, scrollEvents } =
    useLegendScrollAnchor(
      onPositionChange !== undefined,
      displayed.topInset,
      (index) => {
        const piece = pieces[index];
        return piece && keyForPiece(piece);
      },
      (anchor) => onPositionChange?.(toPosition(anchor)),
      displayed.automaticBottomInset,
      PIECE_SEPARATOR_SIZE,
    );
  const holdBeforeReplace = useEffectEvent(holdVisibleContent);
  const handoffToSource = useEffectEvent(() => {
    const anchor = readAnchor();
    props.onSourceFallback(anchor && toPosition(anchor));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- uses the inset-adjusted viewport before replacing LegendList or its rows
  useLayoutEffect(() => {
    if (tooLarge) {
      handoffToSource();
      return;
    }
    if (!rowsChanged) return;
    holdBeforeReplace((key) => document.rows.some(({ line }) => line === Number(key)));
    // oxlint-disable-next-line react/set-state-in-effect -- publishing earlier would replace the measurements used for the hold
    setDisplayed({ document, topInset, automaticBottomInset });
  }, [rowsChanged, tooLarge, document, topInset, automaticBottomInset]);
  useImperativeHandle(props.captureRef, () => captureIfScrolling);
  const [isPullRefreshing, setIsPullRefreshing] = useState(false);
  const refreshControl = onRefresh ? (
    <RefreshControl
      refreshing={isPullRefreshing}
      onRefresh={() => {
        setIsPullRefreshing(true);
        void settlePromise(async () => onRefresh()).finally(() => setIsPullRefreshing(false));
      }}
    />
  ) : undefined;
  return (
    <LegendList
      ref={attachList}
      {...scrollEvents}
      initialScrollIndex={initialScrollIndex}
      renderScrollComponent={NativeScrollView}
      scrollToOverflowEnabled={usesAutomaticInsets && onPositionChange !== undefined}
      contentInsetAdjustmentBehavior="automatic"
      refreshControl={refreshControl}
      data={pieces}
      extraData={definitions}
      keyExtractor={keyForPiece}
      estimatedItemSize={
        (props.lineHeight * pieces.reduce((lines, piece) => lines + piece.lines, 0)) / pieces.length
      }
      recycleItems={false}
      maintainVisibleContentPosition={onPositionChange !== undefined}
      contentContainerStyle={{ paddingHorizontal: 18, paddingVertical: MARKDOWN_VERTICAL_PADDING }}
      ItemSeparatorComponent={PieceSeparator}
      renderItem={({ item }) => (
        <View className="mx-auto w-full max-w-[760px]">
          {props.renderMarkdown(withMarkdownDefinitions(item.text, definitions))}
        </View>
      )}
    />
  );
}

function PieceSeparator() {
  return <View style={{ height: PIECE_SEPARATOR_SIZE }} />;
}
