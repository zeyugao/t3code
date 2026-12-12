import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProjectEntry } from "@t3tools/contracts/project";
import * as Schema from "effect/Schema";

import { scopedThreadKey } from "../../lib/scopedEntities";

const MAX_TABS = 12;
const MAX_THREADS = 50;
const MAX_DRAFTS = 8;
const MAX_TREES = 8;
const MAX_EXPANDED = 128;

export const FileReadingPosition = Schema.Struct({
  line: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  offset: Schema.Finite,
  renderer: Schema.optionalKey(Schema.Literals(["markdown", "source"])),
});
export type FileReadingPosition = typeof FileReadingPosition.Type;
export type FileViewMode = "preview" | "source";
const FileTab = Schema.Struct({
  path: Schema.String,
  mode: Schema.optionalKey(Schema.Literals(["preview", "source"])),
  position: Schema.optionalKey(FileReadingPosition),
  pdfPage: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
});
export type FileTab = typeof FileTab.Type;
const OpenFiles = Schema.Struct({
  tabs: Schema.Array(FileTab),
  recent: Schema.Array(Schema.String),
  activePath: Schema.NullOr(Schema.String),
});
export type OpenFiles = typeof OpenFiles.Type;
const TreeAnchor = Schema.Struct({
  path: Schema.String,
  offset: Schema.Finite,
});
export type TreeAnchor = typeof TreeAnchor.Type;
const TreeReveal = Schema.Struct({
  key: Schema.String,
  path: Schema.String,
  ancestors: Schema.Array(Schema.String),
});
type TreeReveal = typeof TreeReveal.Type;
const PersistedTree = Schema.Struct({
  expandedPaths: Schema.Array(Schema.String),
  anchor: Schema.NullOr(TreeAnchor),
  revealed: Schema.optionalKey(Schema.Array(TreeReveal)),
});
const StoredEntry = Schema.Union([
  Schema.TaggedStruct("tabs", {
    environmentId: Schema.String,
    key: Schema.String,
    value: OpenFiles,
  }),
  Schema.TaggedStruct("tree", {
    environmentId: Schema.String,
    key: Schema.String,
    value: PersistedTree,
  }),
]);
export type StoredFileViewerEntry = typeof StoredEntry.Type;
const parseEntry = Schema.decodeUnknownOption(Schema.fromJsonString(StoredEntry));

export interface ViewerScope {
  readonly environmentId: EnvironmentId;
  readonly key: string;
}

export function treeScope(environmentId: EnvironmentId, cwd: string): ViewerScope {
  return { environmentId, key: JSON.stringify([environmentId, cwd]) };
}

export function fileTabScope(
  environmentId: EnvironmentId,
  cwd: string,
  threadId: ThreadId | null,
): ViewerScope {
  return threadId === null
    ? { environmentId, key: `draft:${treeScope(environmentId, cwd).key}` }
    : { environmentId, key: scopedThreadKey(environmentId, threadId) };
}

export const emptyOpenFiles: OpenFiles = { tabs: [], recent: [], activePath: null };

export function openFile(files: OpenFiles, path: string): OpenFiles {
  if (files.activePath === path) return files;
  const existing = files.tabs.some((tab) => tab.path === path);
  const recent = [...files.recent.filter((item) => item !== path), path].slice(-MAX_TABS);
  return {
    tabs: existing
      ? files.tabs
      : [...files.tabs, { path }].filter((tab) => recent.includes(tab.path)),
    recent,
    activePath: path,
  };
}

export function closeFile(files: OpenFiles, path: string): OpenFiles {
  const index = files.tabs.findIndex((tab) => tab.path === path);
  if (index === -1) return files;
  const tabs = files.tabs.filter((tab) => tab.path !== path);
  const activePath =
    files.activePath === path ? ((tabs[index] ?? tabs[index - 1])?.path ?? null) : files.activePath;
  const next = { tabs, recent: files.recent.filter((item) => item !== path), activePath: null };
  return activePath === null ? next : openFile(next, activePath);
}

export function closeOtherFiles(files: OpenFiles, path: string): OpenFiles {
  const tab = files.tabs.find((item) => item.path === path);
  return tab ? { tabs: [tab], recent: [path], activePath: path } : files;
}

export interface TreeListings {
  readonly entries: ReadonlyMap<string, ReadonlyArray<ProjectEntry>>;
  readonly completeDirectories: ReadonlySet<string>;
  readonly listingCompletedAt: ReadonlyMap<string, number>;
  readonly discoveries: ReadonlyMap<string, ProjectEntry>;
  readonly rootListing: {
    readonly timestamp: number;
    readonly value: { readonly entries: ReadonlyArray<ProjectEntry>; readonly truncated: boolean };
  } | null;
}

const emptyListings: TreeListings = {
  entries: new Map(),
  completeDirectories: new Set(),
  listingCompletedAt: new Map(),
  discoveries: new Map(),
  rootListing: null,
};

const emptyTree = {
  expandedPaths: new Set<string>() as ReadonlySet<string>,
  anchor: null as TreeAnchor | null,
  searchQuery: "",
  listings: emptyListings,
};
export type TreeViewState = typeof emptyTree;

function retainLast<T>(items: Iterable<T>, limit: number) {
  return [...items].slice(-limit);
}

export function fileViewerEntryKey(entry: Pick<StoredFileViewerEntry, "_tag" | "key">) {
  return `${entry._tag}:${entry.key}`;
}

export function decodeFileViewerEntry(raw: string): StoredFileViewerEntry | null {
  const parsed = parseEntry(raw);
  if (parsed._tag === "None") return null;
  const entry = parsed.value;
  if (entry._tag === "tree") {
    return {
      ...entry,
      value: {
        ...entry.value,
        expandedPaths: retainLast(new Set(entry.value.expandedPaths), MAX_EXPANDED),
        revealed: (entry.value.revealed ?? []).slice(-(MAX_THREADS + MAX_DRAFTS)).map((reveal) => ({
          ...reveal,
          ancestors: [...new Set(reveal.ancestors)].slice(0, MAX_EXPANDED),
        })),
      },
    };
  }
  const { tabs, recent, activePath } = entry.value;
  if (
    tabs.length > MAX_TABS ||
    tabs.length !== recent.length ||
    new Set(tabs.map((tab) => tab.path)).size !== tabs.length ||
    new Set(recent).size !== recent.length ||
    !tabs.every((tab) => recent.includes(tab.path)) ||
    (activePath === null ? tabs.length !== 0 : !recent.includes(activePath))
  )
    return null;
  return entry;
}

interface FileViewerPersistence {
  load(): Promise<ReadonlyArray<string>>;
  write(entry: StoredFileViewerEntry, remove: boolean): Promise<void>;
  clear(environmentId: string): Promise<void>;
}

export function createFileViewerStore(persistence: FileViewerPersistence) {
  const viewers = new Map<string, { environmentId: string; value: OpenFiles }>();
  const positionWriters = new WeakMap<FileTab, object>();
  const trees = new Map<
    string,
    {
      environmentId: string;
      value: TreeViewState;
      revealed: Map<string, TreeReveal>;
    }
  >();
  const listeners = new Set<() => void>();
  const dirty = new Map<string, { entry: StoredFileViewerEntry; remove: boolean }>();
  const removedEnvironments = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending = Promise.resolve();
  let hydration: Promise<void> | undefined;
  let ready = false;
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const flush = () => {
    clearTimeout(timer);
    timer = undefined;
    const batch = [...dirty.values()];
    dirty.clear();
    if (batch.length) {
      pending = pending.then(async () => {
        for (const { entry, remove } of batch) {
          try {
            await persistence.write(entry, remove);
          } catch (error) {
            console.warn("[file-viewer] could not persist state", error);
          }
        }
      });
    }
    return pending;
  };
  const queue = (entry: StoredFileViewerEntry, remove = false) => {
    const key = fileViewerEntryKey(entry);
    dirty.delete(key);
    dirty.set(key, { entry, remove });
    timer ??= setTimeout(() => void flush(), 400);
  };
  const treeEntry = (
    scope: { environmentId: string; key: string },
    value: TreeViewState,
    revealed: Iterable<TreeReveal>,
  ): StoredFileViewerEntry => ({
    _tag: "tree",
    ...scope,
    value: {
      expandedPaths: [...value.expandedPaths],
      anchor: value.anchor,
      revealed: [...revealed],
    },
  });
  const trim = () => {
    if (viewers.size > MAX_DRAFTS) {
      const entries = [...viewers];
      const drafts = entries.filter(([key]) => key.startsWith("draft:["));
      const threads = entries.filter(([key]) => !key.startsWith("draft:["));
      for (const [key, { environmentId, value }] of [
        ...drafts.slice(0, -MAX_DRAFTS),
        ...threads.slice(0, -MAX_THREADS),
      ]) {
        viewers.delete(key);
        queue({ _tag: "tabs", environmentId, key, value }, true);
      }
    }
    while (trees.size > MAX_TREES) {
      const first = trees.entries().next().value;
      if (!first) break;
      const [key, { environmentId, value }] = first;
      trees.delete(key);
      queue(treeEntry({ environmentId, key }, value, []), true);
    }
  };
  const hydrate = () =>
    (hydration ??= persistence
      .load()
      .then((rows) => {
        for (const row of rows) {
          const entry = decodeFileViewerEntry(row);
          if (!entry || removedEnvironments.has(entry.environmentId)) continue;
          const { key, environmentId } = entry;
          if (entry._tag === "tabs") viewers.set(key, { environmentId, value: entry.value });
          else
            trees.set(key, {
              environmentId,
              revealed: new Map(entry.value.revealed?.map((reveal) => [reveal.key, reveal])),
              value: {
                ...emptyTree,
                anchor: entry.value.anchor,
                expandedPaths: new Set(entry.value.expandedPaths),
              },
            });
        }
        trim();
      })
      .catch((error: unknown) => {
        console.warn("[file-viewer] could not load state", error);
      })
      .then(() => {
        ready = true;
        notify();
      }));
  const tabs = (scope: ViewerScope | null) =>
    (scope && viewers.get(scope.key)?.value) || emptyOpenFiles;
  const tree = (scope: ViewerScope | null) => (scope && trees.get(scope.key)?.value) || emptyTree;
  const updateTabs = (
    scope: ViewerScope | null,
    update: (value: OpenFiles) => OpenFiles,
    touch = false,
  ) => {
    if (!ready || scope === null || removedEnvironments.has(scope.environmentId)) return;
    const previous = tabs(scope);
    const value = update(previous);
    if (
      previous === value &&
      (!touch || value.tabs.length === 0 || [...viewers.keys()].at(-1) === scope.key)
    )
      return;
    viewers.delete(scope.key);
    if (value.tabs.length > 0)
      viewers.set(scope.key, { environmentId: scope.environmentId, value });
    queue({ _tag: "tabs", ...scope, value }, value.tabs.length === 0);
    trim();
    notify();
  };
  const updateTab = (scope: ViewerScope | null, path: string, update: (tab: FileTab) => FileTab) =>
    updateTabs(scope, (files) => {
      const previous = files.tabs.find((tab) => tab.path === path);
      if (!previous) return files;
      const tab = update(previous);
      if (tab === previous) return files;
      const writer = positionWriters.get(previous);
      if (writer !== undefined) positionWriters.set(tab, writer);
      return { ...files, tabs: files.tabs.map((item) => (item === previous ? tab : item)) };
    });
  const startPositionCapture = (scope: ViewerScope, path: string) => {
    const tab = tabs(scope).tabs.find((item) => item.path === path);
    if (!tab) return undefined;
    const writer = {};
    positionWriters.set(tab, writer);
    return (position: FileReadingPosition | number) => {
      if (typeof position === "number") {
        if (!Number.isSafeInteger(position) || position < 1) return;
        updateTab(scope, path, (current) =>
          positionWriters.get(current) !== writer || current.pdfPage === position
            ? current
            : { ...current, pdfPage: position },
        );
        return;
      }
      if (
        !Number.isSafeInteger(position.line) ||
        position.line < 1 ||
        !Number.isFinite(position.offset)
      )
        return;
      updateTab(scope, path, (current) =>
        positionWriters.get(current) !== writer ||
        (current.position?.line === position.line &&
          current.position.offset === position.offset &&
          current.position.renderer === position.renderer)
          ? current
          : { ...current, position },
      );
    };
  };
  const updateTree = (
    scope: ViewerScope | null,
    update: (value: TreeViewState) => TreeViewState,
    touch = false,
  ) => {
    if (!ready || scope === null || removedEnvironments.has(scope.environmentId)) return;
    const previous = tree(scope);
    const value = update(previous);
    if (previous === value && (!touch || [...trees.keys()].at(-1) === scope.key)) return;
    const next =
      value.expandedPaths.size > MAX_EXPANDED
        ? { ...value, expandedPaths: new Set(retainLast(value.expandedPaths, MAX_EXPANDED)) }
        : value;
    const intentChanged =
      touch || next.expandedPaths !== previous.expandedPaths || next.anchor !== previous.anchor;
    const revealed = trees.get(scope.key)?.revealed ?? new Map<string, TreeReveal>();
    if (intentChanged) trees.delete(scope.key);
    trees.set(scope.key, { environmentId: scope.environmentId, value: next, revealed });
    if (intentChanged) queue(treeEntry(scope, next, revealed.values()));
    trim();
    if (next !== previous) notify();
  };
  const revealTreeSelection = (
    scope: ViewerScope,
    selectionScope: ViewerScope | null,
    path: string | null,
    parents: readonly string[],
    canReveal: (path: string) => boolean,
  ) => {
    const state = trees.get(scope.key);
    if (!state) return;
    const key = selectionScope?.key ?? "";
    const previous = state.revealed.get(key);
    const handled = previous?.path === path ? new Set(previous.ancestors) : new Set<string>();
    const ancestors = parents
      .slice(0, MAX_EXPANDED)
      .filter((parent) => !handled.has(parent) && canReveal(parent));
    if (ancestors.length === 0 && (!previous || previous.path === path)) return;
    state.revealed.delete(key);
    if (path !== null && ancestors.length > 0) {
      state.revealed.set(key, { key, path, ancestors: [...handled, ...ancestors] });
      if (state.revealed.size > MAX_THREADS + MAX_DRAFTS) {
        const oldest = state.revealed.keys().next().value;
        if (oldest !== undefined) state.revealed.delete(oldest);
      }
    }
    if (ancestors.length === 0) {
      queue(treeEntry(scope, state.value, state.revealed.values()));
    } else {
      updateTree(scope, (current) => ({
        ...current,
        expandedPaths: new Set([...current.expandedPaths, ...ancestors]),
      }));
    }
  };
  const removeEnvironment = async (environmentId: string) => {
    removedEnvironments.add(environmentId);
    try {
      await hydration;
      for (const [key, entry] of viewers)
        if (entry.environmentId === environmentId) viewers.delete(key);
      for (const [key, entry] of trees)
        if (entry.environmentId === environmentId) trees.delete(key);
      for (const [key, change] of dirty)
        if (change.entry.environmentId === environmentId) dirty.delete(key);
      notify();
      await flush();
      await persistence.clear(environmentId);
    } finally {
      removedEnvironments.delete(environmentId);
    }
  };
  return {
    subscribe,
    isReady: () => ready,
    hydrate,
    flush,
    tabs,
    tree,
    updateTabs,
    updateTab,
    startPositionCapture,
    updateTree,
    revealTreeSelection,
    removeEnvironment,
  };
}
