import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { Button } from "../../components/ui/Button";
import { LegendList } from "@legendapp/list/react-native";
import { projectEntryPath } from "@t3tools/client-runtime/project-entry-path";
import type { ProjectEntry } from "@t3tools/contracts/project";
import {
  fileSearchQueryCharacters,
  findMatchIndices,
  groupMatchRanges,
} from "@t3tools/shared/searchRanking";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import type { OpenFiles, TreeAnchor } from "./file-viewer-state";
import { basename } from "./filePath";
import { useLegendScrollAnchor } from "./use-legend-scroll-anchor";
import { SymbolView } from "../../components/ui/AppSymbol";
import { T, useGT } from "gt-react-native";
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { Menu } from "../../components/ui/Menu";
import type { FileListActions } from "./use-file-list-actions";

import { AppText as Text } from "../../components/ui/AppText";
import { PierreEntryIcon } from "../../components/PierreEntryIcon";
import { cn } from "../../lib/cn";
import { useContentBottomInset, useContentTopInset } from "../../components/ui/useBarInset";
import {
  buildFileTree,
  flattenFileTree,
  type FileTreeNode,
  type VisibleFileTreeNode,
} from "./fileTree";

const OPTIMISTIC_SELECTION_TIMEOUT_MS = 1_000;
const fileTreeCache = new WeakMap<ReadonlyArray<ProjectEntry>, ReadonlyArray<FileTreeNode>>();

function cachedFileTree(entries: ReadonlyArray<ProjectEntry>): ReadonlyArray<FileTreeNode> {
  const cached = fileTreeCache.get(entries);
  if (cached !== undefined) {
    return cached;
  }
  const tree = buildFileTree(entries);
  fileTreeCache.set(entries, tree);
  return tree;
}

function highlightFileMatch(value: string, indices: readonly number[], selected: boolean) {
  if (indices.length === 0) return value;
  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const [start, end] of groupMatchRanges(indices)) {
    parts.push(
      value.slice(cursor, start),
      <Text
        key={start}
        className={
          selected ? "font-t3-bold text-thread-selected-foreground" : "font-t3-bold text-foreground"
        }
      >
        {value.slice(start, end)}
      </Text>,
    );
    cursor = end;
  }
  parts.push(value.slice(cursor));
  return parts;
}

interface FileTreeRowHandlers {
  readonly onPressDirectory: (path: string, expand: boolean) => void;
  readonly onPreviewFile: (path: string) => void;
  readonly onPressFile: (path: string) => void;
}

// Memoized on plain fields: the list renders every visible row again on each selection, and the
// tree's nodes are rebuilt with it.
const FileTreeRow = memo(function FileTreeRow(props: {
  readonly path: string;
  readonly name: string;
  readonly kind: FileTreeNode["kind"];
  readonly ignored: boolean;
  readonly depth: number;
  readonly selected: boolean;
  readonly expanded: boolean;
  readonly loading: boolean;
  readonly subtitle?: string;
  readonly searchChars?: readonly string[];
  readonly trailing?: ReactNode;
  readonly handlers: FileTreeRowHandlers;
  readonly fileActions?: FileListActions;
}) {
  const { path, name, kind, handlers } = props;
  const gt = useGT();
  const { searchChars, subtitle } = props;
  const nameMatch = searchChars ? findMatchIndices(name, searchChars) : [];
  const nameStart = path.length - name.length;
  const pathMatch =
    searchChars && nameMatch === null ? (findMatchIndices(path, searchChars) ?? []) : [];
  const { fileActions } = props;
  const actions = fileActions
    ? [
        { id: "copy-path", title: gt`Copy path`, image: "doc.on.doc" },
        ...(fileActions.addToChat
          ? [{ id: "add-to-chat", title: gt`Add to chat`, image: "plus.bubble" }]
          : []),
      ]
    : undefined;
  const runAction = (id: string) => {
    if (id === "copy-path") fileActions?.copyPath(projectEntryPath(path));
    if (id === "add-to-chat") fileActions?.addToChat?.(projectEntryPath(path));
  };

  const row = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={path}
      accessibilityState={{ selected: props.selected }}
      accessibilityActions={actions?.map(({ id, title }) => ({ name: id, label: title }))}
      onAccessibilityAction={actions && ((event) => runAction(event.nativeEvent.actionName))}
      onPressIn={() => {
        if (kind === "file") {
          handlers.onPreviewFile(path);
        }
      }}
      onPress={() => {
        if (kind === "directory") {
          handlers.onPressDirectory(path, !props.expanded);
          return;
        }
        handlers.onPressFile(path);
      }}
      className={cn(
        "min-h-[46px] flex-row items-center gap-2 rounded-[12px] px-2 active:bg-subtle android:min-h-[48px]",
        props.trailing ? "flex-1 self-stretch" : cn("mx-2", props.selected && "bg-thread-selected"),
      )}
      style={{ paddingLeft: 8 + props.depth * 18 }}
    >
      {kind === "directory" ? (
        <SymbolView
          name={props.expanded ? "chevron.down" : "chevron.right"}
          size={12}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
      ) : props.searchChars ? null : (
        <View className="w-3" />
      )}
      <PierreEntryIcon path={path} kind={kind} size={17} />
      <View className="min-w-0 flex-1">
        <Text
          className={cn(
            "text-sm leading-normal",
            props.selected && !searchChars ? "font-t3-bold" : "font-t3-medium",
            props.selected
              ? "text-thread-selected-foreground"
              : props.ignored
                ? "text-foreground-tertiary"
                : "text-foreground-secondary",
          )}
          numberOfLines={1}
        >
          {highlightFileMatch(
            name,
            nameMatch ??
              pathMatch.filter((index) => index >= nameStart).map((index) => index - nameStart),
            props.selected,
          )}
        </Text>
        {subtitle ? (
          <Text className="text-xs leading-normal text-foreground-muted" numberOfLines={1}>
            {highlightFileMatch(
              subtitle,
              pathMatch.filter((index) => index < subtitle.length),
              props.selected,
            )}
          </Text>
        ) : null}
      </View>
      {kind === "directory" && props.expanded && props.loading ? (
        <AppActivityIndicator size="small" accessibilityLabel={gt`Loading ${{ name }}`} />
      ) : null}
    </Pressable>
  );
  const trigger = actions ? (
    <Menu
      key={path}
      style={props.trailing ? { flex: 1, alignSelf: "stretch" } : undefined}
      shouldOpenOnLongPress
      actions={actions}
      onPressAction={({ nativeEvent }) => runAction(nativeEvent.event)}
    >
      {row}
    </Menu>
  ) : (
    row
  );
  return props.trailing ? (
    <View
      className={cn(
        "mx-2 flex-row items-center rounded-[12px]",
        props.selected && "bg-thread-selected",
      )}
    >
      {trigger}
      {props.trailing}
    </View>
  ) : (
    trigger
  );
});

export function OpenFileList(props: {
  readonly files: OpenFiles;
  readonly onSelect: (path: string) => void;
  readonly onClose: (path: string) => void;
  readonly onPreview?: (path: string) => void;
  readonly fileActions?: FileListActions;
}) {
  const gt = useGT();
  const handlers: FileTreeRowHandlers = {
    onPressDirectory: () => {},
    onPreviewFile: (path) => props.onPreview?.(path),
    onPressFile: props.onSelect,
  };
  const topInset = useContentTopInset();
  const bottomInset = useContentBottomInset();
  return (
    <ScreenScrollView
      className="flex-1"
      contentInset={{ top: topInset, bottom: bottomInset }}
      contentOffset={{ x: 0, y: -topInset }}
      contentInsetAdjustmentBehavior="never"
      contentContainerClassName="py-2"
    >
      {props.files.tabs.length === 0 ? (
        <Text className="px-4 py-5 text-sm text-foreground-muted">
          <T>No files open</T>
        </Text>
      ) : (
        props.files.tabs.map(({ path }) => {
          const name = basename(path);
          const entry = projectEntryPath(path);
          return (
            <FileTreeRow
              key={path}
              path={path}
              name={name}
              kind="file"
              ignored={false}
              depth={0}
              selected={path === props.files.activePath}
              expanded={false}
              loading={false}
              subtitle={entry.slice(0, entry.length - name.length)}
              trailing={
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Close ${{ title: entry }}`}
                  onPress={() => props.onClose(path)}
                  className="size-[48px] items-center justify-center rounded-[12px] active:bg-subtle"
                >
                  <SymbolView
                    name="xmark"
                    size={13}
                    tintColorClassName="accent-icon-muted"
                    type="monochrome"
                  />
                </Pressable>
              }
              handlers={handlers}
              fileActions={props.fileActions}
            />
          );
        })
      )}
    </ScreenScrollView>
  );
}

export function FileTreeBrowser(props: {
  readonly revealSelection: (path: string | null) => void;
  readonly ready: boolean;
  readonly anchor: TreeAnchor | null;
  readonly onAnchorChange: (anchor: TreeAnchor) => void;
  readonly expandedPaths: ReadonlySet<string>;
  readonly setExpandedPaths: (
    update: (current: ReadonlySet<string>) => ReadonlySet<string>,
  ) => void;
  readonly entries: ReadonlyArray<ProjectEntry>;
  readonly error: string | null;
  readonly isPending: boolean;
  readonly isRefreshing: boolean;
  readonly searchQuery: string;
  readonly searchEntries: ReadonlyArray<ProjectEntry> | null;
  readonly searchTruncated: boolean;
  readonly selectedPath: string | null;
  readonly selectionViewerKey?: string;
  readonly loadingDirectories: ReadonlySet<string>;
  readonly onLoadDirectory: (path: string, retry?: boolean) => void;
  readonly onPreviewFile?: (path: string) => void;
  readonly onRefresh: () => void;
  readonly onSelectFile: (path: string) => void;
  readonly bottomPadding?: number;
  readonly fileActions?: FileListActions;
}) {
  const { expandedPaths, setExpandedPaths } = props;
  const gt = useGT();
  const [placed, setPlaced] = useState(false);
  const [pendingSelection, setPendingSelection] = useState<{
    readonly path: string;
    readonly selectedPathAtPress: string | null;
    readonly viewerKey: string | undefined;
  } | null>(null);
  const pendingIsCurrent =
    pendingSelection !== null &&
    pendingSelection.selectedPathAtPress === props.selectedPath &&
    pendingSelection.viewerKey === props.selectionViewerKey;
  if (pendingSelection !== null && !pendingIsCurrent) setPendingSelection(null);
  const pendingSelectionTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const headerInset = useContentTopInset();
  const bottomInset = useContentBottomInset();
  const { onLoadDirectory, onPreviewFile, onSelectFile, loadingDirectories } = props;
  const selectedPath = pendingIsCurrent ? pendingSelection.path : props.selectedPath;
  const tree = cachedFileTree(props.entries);
  const searching = props.searchEntries !== null;
  const searchChars = searching ? fileSearchQueryCharacters(props.searchQuery) : undefined;
  const treeRows = flattenFileTree({ nodes: tree, expanded: expandedPaths });
  const visibleNodes =
    props.searchEntries === null
      ? treeRows
      : props.searchEntries.flatMap((entry) =>
          entry.kind === "file"
            ? [
                {
                  node: { ...entry, name: basename(entry.path), children: [] },
                  depth: 0,
                },
              ]
            : [],
        );

  const initialAnchor = searching ? null : props.anchor;
  const anchorIndex = initialAnchor
    ? visibleNodes.findIndex(({ node }) => node.path === initialAnchor.path)
    : -1;
  const showList =
    props.ready && (placed || !initialAnchor || anchorIndex !== -1 || !props.isPending);
  const { attachList, scrollEvents } = useLegendScrollAnchor(
    showList && !searching,
    headerInset,
    (index) => treeRows[index]?.node.path,
    ({ key, offset }) => props.onAnchorChange({ path: key, offset }),
  );
  const { revealSelection, selectedPath: controlledSelectedPath } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals the selected file after its directory listings arrive
  useEffect(() => {
    revealSelection(controlledSelectedPath);
  }, [controlledSelectedPath, revealSelection]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the optimistic highlight's timer when the tree closes
  useEffect(() => () => clearTimeout(pendingSelectionTimeout.current), []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests listings for expanded directories that are not yet loaded or pending
  useEffect(() => {
    const visit = (nodes: ReadonlyArray<FileTreeNode>) => {
      for (const node of nodes) {
        if (node.kind !== "directory" || !expandedPaths.has(node.path)) continue;
        onLoadDirectory(node.path);
        visit(node.children);
      }
    };
    visit(tree);
  }, [tree, expandedPaths, onLoadDirectory]);

  const toggleDirectory = (path: string, expand: boolean) => {
    if (expand) onLoadDirectory(path, true);
    setExpandedPaths((current) => {
      const next = new Set(current);
      if (!expand) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };
  const handleSelectFile = (path: string) => {
    clearTimeout(pendingSelectionTimeout.current);
    setPendingSelection({
      path,
      selectedPathAtPress: controlledSelectedPath,
      viewerKey: props.selectionViewerKey,
    });
    pendingSelectionTimeout.current = setTimeout(
      () => setPendingSelection(null),
      OPTIMISTIC_SELECTION_TIMEOUT_MS,
    );
    onSelectFile(path);
  };
  const handlers: FileTreeRowHandlers = {
    onPressDirectory: toggleDirectory,
    onPreviewFile: (path) => onPreviewFile?.(path),
    onPressFile: handleSelectFile,
  };
  const handlersRef = useRef(handlers);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the committed handlers to a ref that the rows' stable handlers call
  useLayoutEffect(() => {
    handlersRef.current = handlers;
  });
  const [rowHandlers] = useState<FileTreeRowHandlers>(() => ({
    onPressDirectory: (path, expand) => handlersRef.current.onPressDirectory(path, expand),
    onPreviewFile: (path) => handlersRef.current.onPreviewFile(path),
    onPressFile: (path) => handlersRef.current.onPressFile(path),
  }));
  const renderItem = ({ item }: { readonly item: VisibleFileTreeNode }) => (
    <FileTreeRow
      path={item.node.path}
      name={item.node.name}
      kind={item.node.kind}
      ignored={item.node.ignored === true}
      depth={item.depth}
      selected={item.node.kind === "file" && item.node.path === selectedPath}
      expanded={expandedPaths.has(item.node.path)}
      loading={loadingDirectories.has(item.node.path)}
      searchChars={searchChars}
      subtitle={
        searching
          ? item.node.path.slice(0, Math.max(0, item.node.path.lastIndexOf("/")))
          : undefined
      }
      handlers={rowHandlers}
      fileActions={props.fileActions}
    />
  );

  const extraData = {
    expandedPaths,
    loadingDirectories,
    selectedPath,
    searchChars,
    fileActions: props.fileActions,
  };

  if (!showList) return <AppActivityIndicator size="small" />;

  // Keep the list as direct screen content so UIKit can apply header insets.
  return (
    <LegendList
      key={searching ? "search" : "browse"}
      ref={attachList}
      {...scrollEvents}
      initialScrollIndex={
        anchorIndex === -1
          ? undefined
          : { index: anchorIndex, viewOffset: -(initialAnchor?.offset ?? 0) }
      }
      onReady={() => {
        if (!searching) setPlaced(true);
      }}
      renderScrollComponent={NativeScrollView}
      nestedScrollEnabled={false}
      contentInset={{ top: headerInset, bottom: bottomInset }}
      alwaysBounceVertical
      className="flex-1"
      data={visibleNodes}
      keyExtractor={(item) => item.node.path}
      contentInsetAdjustmentBehavior="never"
      automaticallyAdjustsScrollIndicatorInsets
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      estimatedItemSize={Platform.OS === "android" ? 48 : 46}
      recycleItems
      maintainVisibleContentPosition={!searching}
      extraData={extraData}
      contentContainerStyle={{ paddingTop: 8, paddingBottom: 8 + (props.bottomPadding ?? 0) }}
      refreshControl={
        <RefreshControl refreshing={props.isRefreshing} onRefresh={props.onRefresh} />
      }
      renderItem={renderItem}
      ListHeaderComponent={
        <>
          {props.error && visibleNodes.length > 0 ? (
            <Text accessibilityRole="alert" className="mx-4 my-2 text-xs text-foreground-muted">
              {props.error}
            </Text>
          ) : null}
          {props.searchTruncated ? (
            <Text className="mx-4 my-2 text-xs text-foreground-muted">
              <T>More search results available. Refine your search to see them.</T>
            </Text>
          ) : null}
        </>
      }
      ListEmptyComponent={
        <View className="px-4 py-5">
          {props.error && visibleNodes.length === 0 ? (
            <>
              <Text className="text-sm font-t3-bold text-foreground">
                <T>Files unavailable</T>
              </Text>
              <Text
                accessibilityRole="alert"
                className="mt-1 text-xs leading-normal text-foreground-muted"
              >
                {props.error}
              </Text>
              <View className="mt-3">
                <Button
                  label={gt`Try again`}
                  tone="secondary"
                  onPress={props.onRefresh}
                  disabled={props.isPending}
                />
              </View>
            </>
          ) : props.isPending ? (
            <AppActivityIndicator size="small" />
          ) : (
            <>
              <Text className="text-sm font-t3-bold text-foreground">
                <T>No files found</T>
              </Text>
              <Text className="mt-1 text-xs leading-normal text-foreground-muted">
                {props.searchQuery.trim().length > 0
                  ? gt`Try a different search.`
                  : gt`The workspace is empty.`}
              </Text>
            </>
          )}
        </View>
      }
    />
  );
}
