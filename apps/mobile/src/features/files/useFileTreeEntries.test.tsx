import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ProjectListEntriesError,
  type ProjectEntry,
  type ProjectListEntriesResult,
} from "@t3tools/contracts/project";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { act, useLayoutEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

type Query = {
  readonly environmentId: EnvironmentId;
  readonly input: {
    readonly cwd: string;
    readonly query?: string;
    readonly directoryPath?: string;
  };
};
type Result =
  | {
      readonly _tag: "Success";
      readonly value: ProjectListEntriesResult;
      readonly timestamp: number;
    }
  | { readonly _tag: "Failure"; readonly cause: Cause.Cause<Error> };
type QueryState = {
  success: AsyncResult.Success<ProjectListEntriesResult, Error> | null;
  data: ProjectListEntriesResult;
  error: string | null;
  failure: ProjectListEntriesError | null;
  isPending: boolean;
  refresh: () => void;
};

const rootEntries: ProjectEntry[] = [{ kind: "directory", path: "src" }];
const firstTarget = { cwd: "/first", environmentId: EnvironmentId.make("first") };

const mocks = vi.hoisted(() => {
  const createState = () => ({
    requests: [] as {
      readonly query: Query;
      readonly signal?: AbortSignal;
      readonly resolve: (result: Result) => void;
    }[],
    responseTimestamp: 0,
    reconnect: () => {},
    rootQuery: null as unknown as QueryState,
    searchQuery: null as unknown as QueryState,
    results: new WeakMap<
      object,
      {
        data: ProjectListEntriesResult;
        error: string | null;
        pending: boolean;
        result: AsyncResult.AsyncResult<ProjectListEntriesResult, Error>;
      }
    >(),
  });
  return { createState, state: createState() };
});

vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  executeAtomQuery: (_registry: unknown, query: Query, options: { signal?: AbortSignal }) =>
    new Promise<Result>((resolve) =>
      mocks.state.requests.push({ query, signal: options.signal, resolve }),
    ),
}));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: { refresh: () => {} } }));
vi.mock("../../state/projects", () => ({
  projectEnvironment: {
    listEntries: (query: Query) => query,
    searchEntries: (query: Query) => query,
  },
}));
vi.mock("../../connection/catalog", () => ({
  environmentCatalog: { sessionGenerationAtom: () => ({}) },
}));
vi.mock("../../state/queries", () => ({ useDebouncedValue: (value: string) => value }));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: Partial<Query>) => {
    const state = mocks.state;
    const query = atom.input?.query === undefined ? state.rootQuery : state.searchQuery;
    if (query.success) return query.success;
    const cached = state.results.get(query);
    if (
      cached &&
      cached.data === query.data &&
      cached.error === query.error &&
      cached.pending === query.isPending
    ) {
      return cached.result;
    }
    const result = query.error
      ? AsyncResult.fail(query.failure ?? new Error(query.error), {
          previousSuccess: Option.some(AsyncResult.success(query.data)),
        })
      : AsyncResult.success(query.data, {
          waiting: query.isPending,
          timestamp: ++state.responseTimestamp,
        });
    state.results.set(query, {
      data: query.data,
      error: query.error,
      pending: query.isPending,
      result,
    });
    return result;
  },
  useAtomRefresh: () => mocks.state.rootQuery.refresh,
  useAtomMount: () => {},
  useAtomSubscribe: (_atom: unknown, callback: () => void) => {
    mocks.state.reconnect = callback;
  },
}));

const { Children, Nothing } = vi.hoisted(() => ({
  Children: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Nothing: () => null,
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  AppState: { addEventListener: () => ({ remove() {} }) },
  View: Children,
  RefreshControl: Nothing,
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
    accessibilityState,
  }: {
    children?: ReactNode;
    onPress: () => void;
    accessibilityLabel?: string;
    accessibilityState?: { selected?: boolean };
  }) => (
    <button
      aria-label={accessibilityLabel}
      data-selected={accessibilityState?.selected}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: Nothing }));
vi.mock("../../native/native-layout-metrics", () => ({ useNativeColumnLayoutMetrics: () => null }));
vi.mock("../../components/ui/useBarInset", () => ({
  useContentTopInset: () => 0,
  useContentBottomInset: () => 0,
}));
vi.mock("@legendapp/list/react-native", () => ({
  LegendList: <T,>(props: {
    data: ReadonlyArray<T>;
    keyExtractor: (item: T) => string;
    renderItem: (info: { item: T }) => ReactNode;
    ListHeaderComponent?: ReactNode;
    ListEmptyComponent?: ReactNode;
  }) => (
    <div>
      {props.ListHeaderComponent}
      {props.data.length === 0
        ? props.ListEmptyComponent
        : props.data.map((item) => (
            <div key={props.keyExtractor(item)}>{props.renderItem({ item })}</div>
          ))}
    </div>
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
  }) => (
    <button aria-label={label} disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: Nothing }));
vi.mock("../../components/ui/Menu", () => ({ Menu: Children }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: Nothing }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <span className={className}>{children}</span>
  ),
}));
vi.mock("../../components/PierreEntryIcon", () => ({ PierreEntryIcon: Nothing }));
vi.mock("../../lib/cn", () => ({ cn: () => "" }));

vi.mock("../../persistence/file-viewer-persistence", () => ({
  fileViewerPersistence: { load: async () => [], write: async () => {}, clear: async () => {} },
}));

import { FileTreeBrowser } from "./FileTreeBrowser";
import { fileTabScope, treeScope } from "./file-viewer-state";
import { fileViewerStore } from "./file-viewer-store";
import { useFileTreeEntries } from "./useFileTreeEntries";

type Hook = typeof useFileTreeEntries;
type Input = Parameters<Hook>[0];

async function setup(withBrowser = false, options?: { deferFileSelection?: boolean }) {
  await fileViewerStore.removeEnvironment(firstTarget.environmentId);
  await fileViewerStore.removeEnvironment("second");
  await fileViewerStore.hydrate();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const state = mocks.createState();
  mocks.state = state;
  const rootQuery: QueryState = {
    success: null,
    data: { entries: rootEntries, truncated: false },
    error: null,
    failure: null,
    isPending: false,
    refresh: vi.fn(),
  };
  state.rootQuery = rootQuery;
  const searchQuery: QueryState = { ...rootQuery, data: { entries: [], truncated: false } };
  state.searchQuery = searchQuery;
  const { requests } = state;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  let current: ReturnType<Hook>;
  let renders = 0;
  let lastTarget: Input = firstTarget;
  const selection = new Map<string, string>();
  const targetKey = (input: Input) => JSON.stringify([input.environmentId, input.cwd]);
  const render = (input: Input) =>
    root.render(<Probe {...input} selectedPath={selection.get(targetKey(input)) ?? null} />);
  function Probe(input: Input) {
    if (++renders > 100 && withBrowser) throw new Error("File tree did not settle");
    const result = useFileTreeEntries(input);
    useLayoutEffect(() => {
      current = result;
    });
    return withBrowser ? (
      <FileTreeBrowser
        key={JSON.stringify([input.environmentId, input.cwd])}
        {...result}
        selectedPath={input.selectedPath ?? null}
        selectionViewerKey={input.selectionScope?.key}
        onLoadDirectory={result.loadDirectory}
        onRefresh={result.refresh}
        onSelectFile={(path) => {
          if (options?.deferFileSelection) return;
          selection.set(targetKey(input), path);
          render(input);
        }}
      />
    ) : null;
  }
  const unmount = () => {
    act(() => root.unmount());
    container.remove();
  };
  return {
    requests,
    rootQuery,
    searchQuery,
    get searchSuccess() {
      const result = searchQuery.success ?? state.results.get(searchQuery)?.result;
      if (result?._tag !== "Success") throw new Error("Search has not succeeded");
      return result;
    },
    get responseTimestamp() {
      return state.responseTimestamp;
    },
    controlSelection(path: string) {
      selection.set(targetKey(lastTarget), path);
    },
    updateView(expanded: string[], selected: string) {
      renders = 0;
      act(() => {
        selection.set(targetKey(lastTarget), selected);
        current.setExpandedPaths(() => new Set(expanded));
        render(lastTarget);
      });
    },
    unmount,
    get current() {
      return current;
    },
    get selectedRow() {
      return container.querySelector('button[data-selected="true"]')?.getAttribute("aria-label");
    },
    get rows() {
      return [...container.querySelectorAll("button")].map((button) =>
        button.getAttribute("aria-label"),
      );
    },
    highlightedParts(path: string) {
      return [...container.querySelectorAll(`button[aria-label="${path}"] .font-t3-bold`)].map(
        (part) => part.textContent,
      );
    },
    press(label: string) {
      renders = 0;
      const button = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      if (!button) throw new Error(`No row labelled ${label}`);
      act(() => button.click());
    },
    render({ searchQuery = "", ...target }: Partial<Input> & { searchQuery?: string } = {}) {
      renders = 0;
      lastTarget = { ...firstTarget, ...target };
      const { cwd, environmentId } = lastTarget;
      act(() => {
        if (cwd !== null && environmentId !== null) {
          fileViewerStore.updateTree(treeScope(environmentId, cwd), (current) =>
            current.searchQuery === searchQuery ? current : { ...current, searchQuery },
          );
        }
        render(lastTarget);
      });
    },
    remount() {
      renders = 0;
      act(() => root.render(null));
      act(() => render(lastTarget));
    },
    load(path = "src", refresh = false) {
      renders = 0;
      act(() => {
        void current.loadDirectory(path, refresh);
      });
    },
    async succeed(index: number, entries: ProjectEntry[] = []) {
      renders = 0;
      await act(async () => {
        requests[index]!.resolve({
          _tag: "Success",
          value: { entries, truncated: false },
          timestamp: ++state.responseTimestamp,
        });
      });
    },
    async fail(index: number, message = "Directory unavailable") {
      renders = 0;
      await act(async () => {
        requests[index]!.resolve({ _tag: "Failure", cause: Cause.fail(new Error(message)) });
      });
    },
    [Symbol.dispose]: unmount,
  };
}

describe("file tree workspace state", () => {
  it("retries failed folders once on reconnect", async () => {
    using screen = await setup();
    screen.render();
    screen.load();
    await screen.fail(0);
    act(() => mocks.state.reconnect());
    expect(screen.requests).toHaveLength(2);
    act(() => mocks.state.reconnect());
    expect(screen.requests).toHaveLength(2);
    await screen.succeed(1);
    act(() => mocks.state.reconnect());
    expect(screen.requests).toHaveLength(2);
  });

  it("publishes immutable loading and loaded snapshots", async () => {
    using screen = await setup();
    screen.render();
    const initial = screen.current;
    screen.load();
    const loading = screen.current;
    expect(loading.isPending).toBe(true);
    expect([...loading.loadingDirectories]).toEqual(["src"]);
    expect([...initial.loadingDirectories]).toEqual([]);
    await screen.succeed(0, [{ kind: "file", path: "src/first.ts" }]);
    expect(screen.current.entries.map((entry) => entry.path)).toEqual(["src", "src/first.ts"]);
    expect([...screen.current.loadedDirectories]).toEqual(["src"]);
    expect(screen.current.isPending).toBe(false);
    expect([...screen.current.loadingDirectories]).toEqual([]);
    expect(loading.entries.map((entry) => entry.path)).toEqual(["src"]);
    expect([...loading.loadedDirectories]).toEqual([]);
    expect([...loading.loadingDirectories]).toEqual(["src"]);
  });

  it.each([{ cwd: "/second" }, { environmentId: EnvironmentId.make("second") }])(
    "isolates directory state and restores it on return from %j",
    async (target) => {
      using screen = await setup();
      screen.render();
      screen.load();
      await screen.succeed(0, [{ kind: "file", path: "src/first.ts" }]);

      screen.updateView(["src"], "src/first.ts");
      const firstView = screen.current;
      screen.render(target);
      expect([...screen.current.expandedPaths]).toEqual([]);
      expect(screen.current.entries.map((entry) => entry.path)).toEqual(["src"]);
      expect([...screen.current.loadedDirectories]).toEqual([]);
      expect([...screen.current.loadingDirectories]).toEqual([]);
      screen.load();
      expect(screen.requests[1]!.query).toEqual({
        environmentId: target.environmentId ?? firstTarget.environmentId,
        input: { cwd: target.cwd ?? firstTarget.cwd, directoryPath: "src" },
      });
      await screen.succeed(1, [{ kind: "file", path: "src/second.ts" }]);

      screen.updateView([], "src/second.ts");
      expect([...firstView.expandedPaths]).toEqual(["src"]);

      screen.render();
      expect([...screen.current.expandedPaths]).toEqual(["src"]);

      expect(screen.current.entries.map((entry) => entry.path)).toEqual(["src", "src/first.ts"]);
      expect([...screen.current.loadedDirectories]).toEqual(["src"]);
      screen.load();
      expect(screen.requests).toHaveLength(3);
      await screen.succeed(2, [{ kind: "file", path: "src/first.ts" }]);

      screen.render(target);
      expect([...screen.current.expandedPaths]).toEqual([]);

      expect(screen.current.entries.map((entry) => entry.path)).toEqual(["src", "src/second.ts"]);
      expect([...screen.current.loadedDirectories]).toEqual(["src"]);
    },
  );

  it("reopens with the workspace's cached rows, expansion, query and scroll anchor", async () => {
    using screen = await setup();
    screen.render();
    screen.load();
    await screen.succeed(0, [{ kind: "file", path: "src/file.ts" }]);
    screen.updateView(["src"], "src/file.ts");
    act(() => {
      screen.current.setSearchQuery("file");
      screen.current.onAnchorChange({ path: "src/file.ts", offset: 13 });
    });
    screen.remount();
    expect(screen.current.searchQuery).toBe("file");
    expect(screen.current.anchor).toEqual({ path: "src/file.ts", offset: 13 });
    expect([...screen.current.expandedPaths]).toEqual(["src"]);
    expect(screen.current.entries).toContainEqual({ kind: "file", path: "src/file.ts" });
    screen.load();
    expect(screen.requests).toHaveLength(2);
    await screen.succeed(1, []);
    expect(screen.current.anchor).toBeNull();
  });

  it("ignores stale successes and failures after leaving and returning to a workspace", async () => {
    using screen = await setup();
    screen.render();
    screen.load();
    screen.load("src/other");
    screen.render({ cwd: "/second" });
    screen.render();
    screen.load();

    await screen.succeed(0, [{ kind: "file", path: "src/stale.ts" }]);
    await screen.fail(1, "Stale error");
    expect(screen.current.entries.map((entry) => entry.path)).toEqual(["src"]);
    expect(screen.current.error).toBeNull();
    expect([...screen.current.loadingDirectories]).toEqual(["src"]);
    expect(screen.current.isPending).toBe(true);

    await screen.succeed(2, [{ kind: "file", path: "src/current.ts" }]);
    expect(screen.current.entries.map((entry) => entry.path)).toEqual(["src", "src/current.ts"]);
    expect(screen.current.error).toBeNull();
    expect(screen.current.isPending).toBe(false);
    expect([...screen.current.loadingDirectories]).toEqual([]);
  });

  it("retains recent listings and expansion when leaving a large workspace", async () => {
    using screen = await setup();
    screen.render();
    const paths = Array.from({ length: 70 }, (_, index) => `src/directory-${index}`);
    screen.load();
    await screen.succeed(
      0,
      paths.map((path) => ({ kind: "directory", path })),
    );
    for (const path of paths) {
      screen.load(path);
      await screen.succeed(screen.requests.length - 1, [{ kind: "file", path: `${path}/file.ts` }]);
    }
    screen.updateView(["src", ...paths], `${paths[69]}/file.ts`);
    screen.render({ cwd: "/other" });
    screen.render();
    expect(screen.current.loadedDirectories.size).toBe(64);
    expect(screen.current.loadedDirectories.has(paths[69]!)).toBe(true);
    expect(screen.current.expandedPaths.size).toBe(71);

    for (let index = 1; index <= 8; index++) screen.render({ cwd: `/workspace-${index}` });
    screen.render();
    expect(screen.current.loadedDirectories.size).toBe(0);
    expect(screen.current.expandedPaths.size).toBe(0);
  });

  it("retries a failed folder only when the user expands it again", async () => {
    using screen = await setup(true);
    screen.render();
    expect(screen.rows).toEqual(["src"]);
    expect(screen.requests).toHaveLength(0);

    screen.press("src");
    expect(screen.requests).toHaveLength(1);
    await screen.fail(0);
    expect(screen.current.error).toBe("Directory unavailable");
    // Re-rendering and the browser's passive expansion effect never retry a failed listing.
    screen.render();
    screen.render();
    expect(screen.requests).toHaveLength(1);
    expect(screen.rows).toEqual(["src"]);

    screen.press("src");
    expect([...screen.current.expandedPaths]).toEqual([]);
    expect(screen.requests).toHaveLength(1);
    screen.press("src");
    expect([...screen.current.expandedPaths]).toEqual(["src"]);
    expect(screen.requests).toHaveLength(2);
    await screen.succeed(1, [{ kind: "file", path: "src/file.ts" }]);
    expect(screen.current.error).toBeNull();
    expect(screen.rows).toEqual(["src", "src/file.ts"]);

    // A loaded folder serves from cache on collapse and expand.
    screen.press("src");
    screen.press("src");
    expect(screen.rows).toEqual(["src", "src/file.ts"]);
    expect(screen.requests).toHaveLength(2);
  });

  it("reveals a new active file on remount without reopening a deliberately collapsed folder", async () => {
    using screen = await setup(true);
    screen.controlSelection("src/nested/first.ts");
    screen.render();
    expect([...screen.current.expandedPaths]).toEqual(["src"]);
    await screen.succeed(0, [{ kind: "directory", path: "src/nested" }]);
    await screen.succeed(1, [{ kind: "file", path: "src/nested/first.ts" }]);
    expect(screen.rows).toContain("src/nested/first.ts");
    screen.press("src");
    screen.remount();
    expect(screen.rows).toEqual(["src"]);

    screen.controlSelection("src/nested/second.ts");
    screen.remount();
    expect(screen.current.expandedPaths).toEqual(new Set(["src", "src/nested"]));
    await screen.succeed(2, [{ kind: "directory", path: "src/nested" }]);
    await screen.succeed(3, [{ kind: "file", path: "src/nested/second.ts" }]);
    expect(screen.rows).toContain("src/nested/second.ts");
  });

  it("scopes an unresolved highlight to the viewer and yields to the route when it settles", async () => {
    using screen = await setup(true, { deferFileSelection: true });
    const viewer = (id: string) =>
      fileTabScope(firstTarget.environmentId, firstTarget.cwd, ThreadId.make(id));
    const first = { selectionScope: viewer("a") };
    screen.render(first);
    screen.press("src");
    await screen.succeed(0, [
      { kind: "file", path: "src/a.ts" },
      { kind: "file", path: "src/b.ts" },
    ]);
    screen.press("src/a.ts");
    expect(screen.selectedRow).toBe("src/a.ts");
    screen.render({ selectionScope: viewer("b") });
    expect(screen.selectedRow).toBeUndefined();
    expect(screen.rows).toContain("src/a.ts");
    screen.render(first);
    expect(screen.selectedRow).toBeUndefined();
    screen.press("src/a.ts");
    screen.controlSelection("src/b.ts");
    screen.render(first);
    expect(screen.selectedRow).toBe("src/b.ts");
  });

  it("reveals a controlled leaf-only search result after search clears", async () => {
    using screen = await setup(true);
    screen.render();
    screen.searchQuery.data = {
      entries: [{ kind: "file", path: "src/new/file.ts" }],
      truncated: false,
    };
    screen.controlSelection("src/new/file.ts");
    screen.render({ searchQuery: "file" });
    expect([...screen.current.expandedPaths]).toEqual(["src", "src/new"]);
    screen.render();
    expect(screen.current.entries.map((entry) => entry.path)).toContain("src/new/file.ts");
  });

  it("shows file results in ranked order and restores the tree when the query clears", async () => {
    using screen = await setup(true);
    screen.render();
    expect(screen.rows).toEqual(["src"]);
    screen.searchQuery.data = {
      entries: [
        { kind: "file", path: "z/variants.yaml" },
        { kind: "directory", path: "variants" },
        { kind: "file", path: "a/variants.py" },
        { kind: "file", path: "src/validate_variants.ts" },
      ],
      truncated: false,
    };
    screen.render({ searchQuery: "variants" });
    expect(screen.rows).toEqual(["z/variants.yaml", "a/variants.py", "src/validate_variants.ts"]);
    screen.render();
    expect(screen.rows).toEqual(["src"]);
  });

  it("emphasizes fuzzy filename matches and matches spanning the parent directory", async () => {
    using screen = await setup(true);
    const fuzzy = "v4/scripts/validation_artifact_transport.ts";
    const exact = "src/variants.yaml";
    screen.searchQuery.data = {
      entries: [
        { kind: "file", path: exact },
        { kind: "file", path: fuzzy },
      ],
      truncated: false,
    };
    screen.render({ searchQuery: "variants" });
    expect(screen.highlightedParts(exact)).toEqual(["variants"]);
    expect(screen.highlightedParts(fuzzy)).toEqual(["va", "r", "i", "a", "n", "t", "s"]);

    screen.searchQuery.data = { entries: [{ kind: "file", path: exact }], truncated: false };
    screen.render({ searchQuery: "src var" });
    expect(screen.highlightedParts(exact)).toEqual(["var", "src"]);
  });

  it.each(["collapse", "delete"])("settles controlled selection after %s", async (action) => {
    using screen = await setup(true);
    screen.render();
    screen.updateView([], "src/nested/file.ts");
    await screen.succeed(0, [{ kind: "directory", path: "src/nested" }]);
    expect([...screen.current.expandedPaths]).toEqual(["src", "src/nested"]);
    if (action === "collapse") {
      screen.updateView([], "src/nested/file.ts");
      expect([...screen.current.expandedPaths]).toEqual([]);
      screen.render({ cwd: "/second" });
      screen.render();
      expect([...screen.current.expandedPaths]).toEqual([]);
    }
    screen.rootQuery.data = { entries: [], truncated: false };
    screen.render();
    expect([...screen.current.expandedPaths]).toEqual([]);
    if (action === "delete") {
      screen.controlSelection("src/nested/file.ts");
      screen.searchQuery.data = {
        entries: [
          { kind: "directory", path: "src" },
          { kind: "directory", path: "src/nested" },
          { kind: "file", path: "src/nested/file.ts" },
        ],
        truncated: false,
      };
      screen.rootQuery.failure = new ProjectListEntriesError({
        cwd: "/first",
        failure: "workspace_root_not_found",
      });
      screen.rootQuery.error = screen.rootQuery.failure.message;
      const requestCount = screen.requests.length;
      for (const error of [null, "Search unavailable"]) {
        screen.searchQuery.error = error;
        screen.render({ searchQuery: "nested" });
        expect(screen.current.entries).toEqual([]);
        expect([...screen.current.expandedPaths]).toEqual([]);
        expect([...screen.current.loadedDirectories]).toEqual([]);
        expect(screen.current.isPending).toBe(false);
        expect(screen.requests).toHaveLength(requestCount);
      }
    }
  });

  it.each(["return", "missing root"])(
    "revalidates retained children after %s without clearing for transient errors",
    async (scenario) => {
      using screen = await setup();
      screen.render();
      screen.load();
      await screen.succeed(0, [{ kind: "file", path: "src/old.ts" }]);
      screen.updateView(["src"], "src/old.ts");
      screen.render({ cwd: "/second" });
      screen.render();
      screen.rootQuery.error = "Connection unavailable";
      screen.render();

      expect(screen.current.entries.map((entry) => entry.path)).toEqual(["src", "src/old.ts"]);
      if (scenario === "missing root") {
        screen.rootQuery.failure = new ProjectListEntriesError({
          cwd: "/first",
          failure: "workspace_root_not_found",
        });
        screen.rootQuery.error = screen.rootQuery.failure.message;
        expect(screen.rootQuery.error).toBe("Failed to list workspace entries in '/first'.");
        screen.render();
        expect([...screen.current.expandedPaths]).toEqual([]);
        expect([...screen.current.loadedDirectories]).toEqual([]);
      }
      screen.rootQuery.error = null;
      screen.rootQuery.failure = null;
      screen.render();
      if (scenario === "missing root") {
        expect(screen.current.entries.map((entry) => entry.path)).toEqual(["src"]);
      }
      screen.load();
      expect(screen.requests).toHaveLength(2);
      await screen.succeed(1, []);
      expect(screen.current.entries.map((entry) => entry.path)).toEqual(["src"]);
    },
  );

  it.each(["new", "src/new"])(
    "keeps search discovery %s until its parent listing revalidates it",
    async (path) => {
      using screen = await setup();
      screen.render();
      screen.load();
      await screen.succeed(0, []);
      screen.searchQuery.data = {
        entries: [{ kind: "file", path: `${path}/file.ts` }],
        truncated: false,
      };
      screen.render({ searchQuery: "new" });
      const expanded = path.includes("/") ? ["src", path] : [path];
      screen.updateView(expanded, `${path}/file.ts`);
      expect([...screen.current.expandedPaths]).toEqual(expanded);
      screen.load(path);
      await screen.succeed(1, [
        { kind: "file", path: `${path}/file.ts` },
        { kind: "file", path: `${path}/other.ts` },
      ]);
      expect([...screen.current.loadedDirectories]).toEqual(["src", path]);

      const cachedSearch = screen.searchSuccess;
      for (const searchQuery of ["", "other"]) {
        screen.searchQuery.data = { entries: [], truncated: false };
        screen.render({ searchQuery });
        expect([...screen.current.expandedPaths]).toEqual(expanded);
        expect([...screen.current.loadedDirectories]).toEqual(["src", path]);
        expect(screen.current.entries).toContainEqual({ kind: "file", path: `${path}/file.ts` });
        expect(screen.current.entries).toContainEqual({ kind: "file", path: `${path}/other.ts` });
      }

      screen.render();
      for (const target of [{ cwd: "/second" }, { environmentId: EnvironmentId.make("second") }]) {
        screen.render(target);
        screen.render();
        expect([...screen.current.expandedPaths]).toEqual(expanded);
        expect([...screen.current.loadedDirectories]).toEqual(["src", path]);
        expect(screen.current.entries).toContainEqual({ kind: "file", path: `${path}/other.ts` });
      }

      screen.searchQuery.data = {
        entries: [{ kind: "file", path: `${path}/file.ts` }],
        truncated: false,
      };
      screen.render({ searchQuery: "new" });
      for (const equalContents of [false, true]) {
        // A later parent listing wins over retained discovery evidence.
        if (path.includes("/")) {
          // Refresh re-lists the root and every reachable folder; the empty parent prunes the child.
          const refreshed = screen.requests.length;
          act(() => {
            void screen.current.refresh();
          });
          expect(screen.requests.slice(refreshed).map((request) => request.query.input)).toEqual([
            { cwd: "/first", directoryPath: "" },
            { cwd: "/first", query: "new", limit: 200, kind: "file" },
            { cwd: "/first", directoryPath: "src" },
            { cwd: "/first", directoryPath: path },
          ]);
          // The parent settles last so its listing carries the newest response timestamp.
          for (const index of [refreshed, refreshed + 1, refreshed + 3, refreshed + 2]) {
            await screen.succeed(index, []);
          }
        } else {
          const cachedData = screen.rootQuery.data;
          screen.rootQuery.isPending = true;
          screen.render({ searchQuery: "new" });

          screen.rootQuery.isPending = false;
          expect(screen.rootQuery.data).toBe(cachedData);
          screen.render({ searchQuery: "new" });
        }
        expect([...screen.current.expandedPaths]).toEqual(path.includes("/") ? ["src"] : []);
        expect([...screen.current.loadedDirectories]).toEqual(["src"]);

        // Cover an older cache and the timestamp's ambiguous same-millisecond boundary.
        for (const success of [
          cachedSearch,
          AsyncResult.success(cachedSearch.value, { timestamp: screen.responseTimestamp }),
        ]) {
          screen.searchQuery.data = { entries: [], truncated: false };
          screen.render({ searchQuery: "other" });
          screen.searchQuery.success = success;
          screen.searchQuery.data = success.value;
          screen.render({ searchQuery: "new" });
          screen.updateView(expanded, `${path}/file.ts`);
          const requestCount = screen.requests.length;
          screen.load(path);
          expect(screen.requests).toHaveLength(requestCount + 1);
          await screen.fail(requestCount);
          screen.searchQuery.success = null;
          screen.render();

          expect([...screen.current.expandedPaths]).toEqual(path.includes("/") ? ["src"] : []);
          expect([...screen.current.loadedDirectories]).toEqual(["src"]);
          expect(
            screen.current.entries.some(
              (entry) => entry.path === path || entry.path.startsWith(`${path}/`),
            ),
          ).toBe(false);
        }

        const cachedSearchData = screen.searchQuery.data;
        screen.searchQuery.isPending = true;
        screen.render({ searchQuery: "new" });
        expect([...screen.current.loadedDirectories]).toEqual(["src"]);
        screen.searchQuery.isPending = false;
        if (!equalContents) {
          screen.searchQuery.data = {
            ...cachedSearchData,
            entries: [...cachedSearchData.entries, { kind: "file", path: `${path}/added.ts` }],
          };
        }
        expect(screen.searchQuery.data === cachedSearchData).toBe(equalContents);
        screen.render({ searchQuery: "new" });
        screen.updateView(expanded, `${path}/file.ts`);
        screen.load(path);
        await screen.succeed(screen.requests.length - 1, [
          { kind: "file", path: `${path}/file.ts` },
          { kind: "file", path: `${path}/recreated.ts` },
        ]);
        expect([...screen.current.expandedPaths]).toEqual(expanded);
        expect([...screen.current.loadedDirectories]).toEqual(["src", path]);
        expect(screen.current.entries).toContainEqual({ kind: "file", path: `${path}/file.ts` });
        expect(screen.current.entries).toContainEqual({
          kind: "file",
          path: `${path}/recreated.ts`,
        });
      }
    },
  );

  it("prunes deleted directory contents and expansion after a fresh parent listing", async () => {
    using screen = await setup();
    screen.render();
    screen.load();
    await screen.succeed(0, [{ kind: "directory", path: "src/nested" }]);
    screen.load("src/nested");
    await screen.succeed(1, [{ kind: "file", path: "src/nested/file.ts" }]);
    screen.updateView(["src", "src/nested"], "src/nested/file.ts");
    screen.rootQuery.data = { entries: [], truncated: true };
    screen.render();
    expect([...screen.current.loadedDirectories]).toEqual(["src", "src/nested"]);

    screen.rootQuery.data = { entries: [], truncated: false };
    screen.render();
    expect(screen.current.entries).toEqual([]);
    expect([...screen.current.loadedDirectories]).toEqual([]);
    expect([...screen.current.expandedPaths]).toEqual([]);
    screen.rootQuery.data = { entries: rootEntries, truncated: false };
    screen.render();
    expect(screen.current.entries.map((entry) => entry.path)).toEqual(["src"]);
  });
});
