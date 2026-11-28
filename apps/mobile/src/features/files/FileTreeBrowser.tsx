import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { Button } from "../../components/ui/Button";
import { LegendList } from "@legendapp/list/react-native";
import type { ProjectEntry } from "@t3tools/contracts";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import type { TreeAnchor } from "./file-viewer-state";
import { basename } from "./filePath";
import { useLegendScrollAnchor } from "./use-legend-scroll-anchor";
import { SymbolView } from "../../components/ui/AppSymbol";
import { T, useGT } from "gt-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Platform, Pressable, View } from "react-native";
import { RefreshControl } from "../../components/ui/RefreshControl";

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

const FileTreeRow = function FileTreeRow(props: {
  readonly item: VisibleFileTreeNode;
  readonly selected: boolean;
  readonly expanded: boolean;
  readonly loading: boolean;
  readonly subtitle?: string;
  readonly trailing?: ReactNode;
  readonly onPressDirectory?: (path: string, expand: boolean) => void;
  readonly onPreviewFile?: (path: string) => void;
  readonly onPressFile: (path: string) => void;
}) {
  const { node, depth } = props.item;
  const gt = useGT();

  const row = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={node.path}
      accessibilityState={{ selected: props.selected }}
      onPressIn={() => {
        if (node.kind === "file") {
          props.onPreviewFile?.(node.path);
        }
      }}
      onPress={() => {
        if (node.kind === "directory") {
          props.onPressDirectory?.(node.path, !props.expanded);
          return;
        }
        props.onPressFile(node.path);
      }}
      className={cn(
        "min-h-[46px] flex-row items-center gap-2 rounded-[12px] px-2 active:bg-subtle android:min-h-[48px]",
        props.trailing ? "flex-1 self-stretch" : cn("mx-2", props.selected && "bg-thread-selected"),
      )}
      style={{ paddingLeft: 8 + depth * 18 }}
    >
      {node.kind === "directory" ? (
        <SymbolView
          name={props.expanded ? "chevron.down" : "chevron.right"}
          size={12}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
      ) : (
        <View className="w-3" />
      )}
      <PierreEntryIcon path={node.path} kind={node.kind} size={17} />
      <View className="min-w-0 flex-1">
        <Text
          className={cn(
            "text-sm leading-normal",
            props.selected
              ? "font-t3-bold text-thread-selected-foreground"
              : node.ignored
                ? "font-t3-medium text-foreground-tertiary"
                : "font-t3-medium text-foreground-secondary",
          )}
          numberOfLines={1}
        >
          {node.name}
        </Text>
        {props.subtitle ? (
          <Text className="text-xs leading-normal text-foreground-muted" numberOfLines={1}>
            {props.subtitle}
          </Text>
        ) : null}
      </View>
      {node.kind === "directory" && props.expanded && props.loading ? (
        <AppActivityIndicator
          size="small"
          accessibilityLabel={gt("Loading {name}", { name: node.name })}
        />
      ) : null}
    </Pressable>
  );
  return props.trailing ? (
    <View
      className={cn(
        "mx-2 flex-row items-center rounded-[12px]",
        props.selected && "bg-thread-selected",
      )}
    >
      {row}
      {props.trailing}
    </View>
  ) : (
    row
  );
};

export function OpenFileTabs(props: {
  readonly paths: ReadonlyArray<string>;
  readonly activePath: string | null;
  readonly onSelect: (path: string) => void;
  readonly onClose: (path: string) => void;
  readonly onPreview?: (path: string) => void;
}) {
  const gt = useGT();
  const label = gt("Open files", { $context: "section title, files already open" });
  const [expanded, setExpanded] = useState(true);
  const { activePath } = props;
  const paths = props.paths.filter((path) => path !== activePath).reverse();
  if (activePath !== null) paths.unshift(activePath);

  return (
    <View className="mb-2 border-b border-border pb-2">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded(!expanded)}
        className="mx-2 min-h-[48px] flex-row items-center gap-2 rounded-[12px] px-2 active:bg-subtle"
      >
        <SymbolView
          name={expanded ? "chevron.down" : "chevron.right"}
          size={12}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
        <Text className="font-t3-bold text-sm text-foreground-secondary">{label}</Text>
      </Pressable>
      {expanded
        ? paths.map((path) => {
            const name = basename(path);
            return (
              <FileTreeRow
                key={path}
                item={{ node: { kind: "file", name, path, children: [] }, depth: 0 }}
                selected={path === activePath}
                expanded={false}
                loading={false}
                subtitle={path.slice(0, path.length - name.length)}
                trailing={
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt("Close {title}", { title: path })}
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
                onPreviewFile={props.onPreview}
                onPressFile={props.onSelect}
              />
            );
          })
        : null}
    </View>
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
  readonly searchResultPaths: ReadonlySet<string> | null;
  readonly searchTruncated: boolean;
  readonly selectedPath: string | null;
  readonly selectionViewerKey?: string;
  readonly loadingDirectories: ReadonlySet<string>;
  readonly onLoadDirectory: (path: string, retry?: boolean) => void;
  readonly onPreviewFile?: (path: string) => void;
  readonly onRefresh: () => void;
  readonly onSelectFile: (path: string) => void;
  readonly openFilesHeader?: ReactNode;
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
  const visibleNodes = flattenFileTree({
    nodes: tree,
    expanded: expandedPaths,
    searchResultPaths: props.searchResultPaths,
  });

  const initialAnchor = props.openFilesHeader ? null : props.anchor;
  const anchorIndex = initialAnchor
    ? visibleNodes.findIndex(({ node }) => node.path === initialAnchor.path)
    : -1;
  const showList =
    props.ready && (placed || !initialAnchor || anchorIndex !== -1 || !props.isPending);
  const { attachList, scrollEvents } = useLegendScrollAnchor(
    showList,
    headerInset,
    (index) => visibleNodes[index]?.node.path,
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
      if (next.has(path)) {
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
  const renderItem = ({ item }: { readonly item: VisibleFileTreeNode }) => (
    <FileTreeRow
      item={item}
      selected={item.node.kind === "file" && item.node.path === selectedPath}
      expanded={expandedPaths.has(item.node.path)}
      loading={loadingDirectories.has(item.node.path)}
      onPressDirectory={toggleDirectory}
      onPreviewFile={onPreviewFile}
      onPressFile={handleSelectFile}
    />
  );

  const extraData = { expandedPaths, loadingDirectories, selectedPath };

  if (!showList) return <AppActivityIndicator size="small" />;

  // Keep the list as direct screen content so UIKit can apply header insets.
  return (
    <LegendList
      ref={attachList}
      {...scrollEvents}
      initialScrollIndex={
        anchorIndex === -1
          ? undefined
          : { index: anchorIndex, viewOffset: -(initialAnchor?.offset ?? 0) }
      }
      onReady={() => setPlaced(true)}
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
      maintainVisibleContentPosition
      extraData={extraData}
      contentContainerStyle={{ paddingTop: 8, paddingBottom: 8 }}
      refreshControl={
        <RefreshControl refreshing={props.isRefreshing} onRefresh={props.onRefresh} />
      }
      renderItem={renderItem}
      ListHeaderComponent={
        <>
          {props.openFilesHeader}
          {props.error && props.entries.length > 0 ? (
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
          {props.error && props.entries.length === 0 ? (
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
                  label={gt("Try again")}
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
                  ? gt("Try a different search.")
                  : gt("The workspace is empty.")}
              </Text>
            </>
          )}
        </View>
      }
    />
  );
}
