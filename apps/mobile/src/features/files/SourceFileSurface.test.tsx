import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeVM from "node:vm";
import {
  act,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import type { LegendListRef } from "@legendapp/list/react-native";
import { createRoot } from "react-dom/client";
import { Platform } from "react-native";
import { expect, it, vi } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { splitMarkdown } from "@t3tools/shared/markdownChunks";

import type { NativeViewportSample } from "../diffs/nativeReviewDiffSurface";

const settings = vi.hoisted(() => ({
  wrap: false,
  markdownListReady: true,
  captureViewport: undefined as (() => Promise<NativeViewportSample | null>) | undefined,
}));

vi.mock("react-native", () => ({
  Platform: { OS: process.env.T3_MOBILE_TEST_PLATFORM === "android" ? "android" : "ios" },
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  ActivityIndicator: () => null,
  StyleSheet: { absoluteFill: {} },
  useWindowDimensions: () => ({ width: 390 }),
}));
vi.mock("@t3tools/mobile-source-text", () => ({ SourceText: () => null }));
vi.mock("react-native-webview", () => ({ WebView: () => null }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 74, bottom: 34 }),
}));
vi.mock("@effect/atom-react", async () => {
  const { AsyncResult } = await import("effect/reactivity");
  return { useAtomValue: () => AsyncResult.success(null) };
});
vi.mock("./sourceHighlightingState", () => ({ sourceHighlightAtom: () => null }));
vi.mock("../../components/ui/useBarInset", () => ({
  useBarOverlap: () => (Platform.OS === "ios" ? 74 : 0),
  useContentBottomInset: () => 34,
}));
vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));
vi.mock("../../components/ui/LoadingStrip", () => ({ LoadingStrip: () => null }));
vi.mock("../../components/ui/RefreshControl", () => ({ RefreshControl: () => null }));
vi.mock("@react-navigation/native", () => ({ useNavigation: () => ({}) }));
vi.mock("../../components/ui/FilePreviewModal", () => ({ FilePreviewModal: () => null }));
vi.mock("../../components/ui/VideoPreviewModal", () => ({ VideoPreviewModal: () => null }));
vi.mock("../../native/SelectableMarkdownText", () => ({ SelectableMarkdownText: () => null }));
vi.mock("../../native/useMarkdownImageSource", () => ({ useMarkdownImageSource: () => null }));
vi.mock("../threads/ThreadMarkdownImage", () => ({}));
vi.mock("../threads/ThreadMarkdownVideo", () => ({}));
vi.mock("../../native/NativeScrollViewMarker", () => ({ NativeScrollView: () => null }));
vi.mock("../../native/native-layout-metrics", () => ({ useNativeColumnLayoutMetrics: () => null }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("../review/nativeReviewDiffAdapter", () => ({ createNativeReviewDiffTheme: () => ({}) }));
vi.mock("../review/reviewDiffRendering", () => ({
  REVIEW_MONO_FONT_FAMILY: "mono",
  renderVisibleWhitespace: (line: string) => line,
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({
    appearance: { baseFontSize: 14 },
    themeAppearance: "light",
    themeId: "test",
    fontFamilies: { regular: "system", bold: "system-bold" },
    monoFontFamily: "monospace",
  }),
}));
vi.mock("../settings/appearance/useAppearanceCodeSurface", () => ({
  useAppearanceCodeSurface: () => ({
    codeWordBreak: settings.wrap,
    codeSurface: { rowHeight: 20 },
    nativeSourceStyle: { rowHeight: 20 },
  }),
}));
vi.mock("../../components/ui/EmptyState", () => ({ EmptyState: () => null }));
vi.mock("../../state/server", () => ({ serverEnvironment: {} }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: {} }));
vi.mock("expo", () => ({
  requireOptionalNativeModule: () => ({ captureViewportAnchor: settings.captureViewport }),
  requireNativeView: () => LegacyNativeView,
}));

function LegacyNativeView({
  ref,
  initialRowIndex,
}: {
  readonly ref: Ref<unknown>;
  readonly initialRowIndex: number;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  useImperativeHandle(ref, () => ({
    setRowsJson() {
      if (viewport.current && initialRowIndex >= 0) {
        viewport.current.scrollTop = initialRowIndex * 20 - 160;
      }
    },
    setTokensJson() {},
  }));
  return <div data-reader ref={viewport} />;
}

vi.mock("@legendapp/list/react-native", () => ({ LegendList: ReadingList }));

function loadNativeList() {
  const require = NodeModule.createRequire(import.meta.url);
  const path = NodePath.join(
    NodePath.dirname(require.resolve("@legendapp/list/react-native")),
    "react-native.js",
  );
  const source = `${NodeFS.readFileSync(path, "utf8")}\nmodule.exports = { createImperativeHandle, prepareMVCP, normalizeMaintainVisibleContentPosition };`;
  const inert: object = new Proxy(function () {}, {
    get: (_object, key) => (key === Symbol.toPrimitive ? () => "" : inert),
    apply: () => inert,
  });
  const module = { exports: {} };
  NodeVM.compileFunction(source, ["exports", "require", "module"], { filename: path })(
    module.exports,
    (id: string) =>
      id === "react-native"
        ? new Proxy(
            { Platform, I18nManager: { isRTL: false } },
            {
              get: (object, key) => Reflect.get(object, key) ?? inert,
            },
          )
        : inert,
    module,
  );
  return module.exports as {
    createImperativeHandle: (
      ctx: unknown,
    ) => Pick<LegendListRef, "anchorVisibleContent" | "getState">;
    prepareMVCP: (ctx: unknown, dataChanged: boolean) => (() => void) | undefined;
    normalizeMaintainVisibleContentPosition: (enabled: boolean | undefined) => object;
  };
}

const nativeList = loadNativeList();

type MeasuredRow = string | { text: string; lines: number };
type ReadingListProps<T> = {
  readonly initialScrollIndex?: { index: number; viewPosition?: number; viewOffset?: number };
  readonly data: ReadonlyArray<T>;
  readonly keyExtractor: (item: T, index: number) => string;
  readonly maintainVisibleContentPosition?: boolean;
  readonly estimatedItemSize: number;
  readonly ItemSeparatorComponent?: unknown;
  readonly contentContainerStyle: {
    paddingTop?: number;
    paddingBottom?: number;
    paddingVertical?: number;
  };
};

function ReadingList<T extends MeasuredRow>({
  ref,
  onMomentumScrollBegin,
  onMomentumScrollEnd,
  ...props
}: ReadingListProps<T> & {
  readonly ref: Ref<unknown>;
  readonly onMomentumScrollBegin?: () => void;
  readonly onMomentumScrollEnd?: () => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [model] = useState(() => createReadingListModel(props));
  useImperativeHandle(ref, () => model.ref, [model]);
  useLayoutEffect(() => model.layout(viewport.current!, props));
  return (
    <div
      data-reader={typeof props.data[0] === "string" ? "source" : "markdown"}
      ref={viewport}
      onMouseDown={onMomentumScrollBegin}
      onMouseUp={onMomentumScrollEnd}
    />
  );
}

// Supply measured geometry and a native offset; let the installed bundle choose and apply MVCP.
function createReadingListModel<T extends MeasuredRow>({
  data,
  keyExtractor,
  maintainVisibleContentPosition,
  contentContainerStyle: {
    paddingVertical = 0,
    paddingTop = paddingVertical,
    paddingBottom = paddingVertical,
  },
}: ReadingListProps<T>) {
  let inset = { top: 0, bottom: 0 };
  let viewport: HTMLDivElement | undefined;
  const height = 624;
  const ctx = {
    values: new Map<string, unknown>([
      ["readyToRender", true],
      ["stylePaddingTop", paddingTop],
    ]),
    listeners: new Map(),
    scrollAxisGap: 0,
    state: {
      didFinishInitialScroll: typeof data[0] === "string" || settings.markdownListReady,
      didContainersLayout: true,
      scheduledWork: { timeout: () => {}, cancel: () => {}, has: () => false },
      scrollHistory: [],
      scroll: 0,
      scrollLength: height,
      totalSize: 0,
      props: {
        data,
        keyExtractor,
        stylePaddingTop: paddingTop,
        stylePaddingBottom: paddingBottom,
        maintainVisibleContentPosition: nativeList.normalizeMaintainVisibleContentPosition(
          maintainVisibleContentPosition,
        ),
      },
      refScroller: { current: { getCurrentScrollOffset: () => viewport?.scrollTop ?? 0 } },
      scrollAdjustHandler: {
        getAdjust: () => 0,
        requestAdjust: (diff: number) => {
          viewport!.scrollTop += diff;
        },
      },
      indexByKey: new Map<string, number>(),
      previousIndexByKey: new Map<string, number>(),
      positions: [] as number[],
      sizesKnown: new Map<string, number>(),
      idCache: [] as string[],
      idsInView: [] as string[],
    },
  };
  const ref = {
    ...nativeList.createImperativeHandle(ctx),
    reportContentInset(adjusted: { top: number; bottom?: number }) {
      inset = { top: adjusted.top, bottom: adjusted.bottom ?? 0 };
    },
  };
  function layout(
    reader: HTMLDivElement,
    {
      data,
      keyExtractor,
      initialScrollIndex,
      estimatedItemSize,
      ItemSeparatorComponent,
    }: ReadingListProps<T>,
  ) {
    viewport = reader;
    const keys = data.map(keyExtractor);
    const separatorAt = (index: number) =>
      ItemSeparatorComponent && index < data.length - 1 ? 20 : 0;
    let totalSize = 0;
    const sizes = new Map<string, number>();
    const positions = data.map((item, index) => {
      const position = totalSize;
      const content = typeof item === "string" ? estimatedItemSize : item.lines * 8;
      const size = content + separatorAt(index);
      sizes.set(keys[index]!, size);
      totalSize += size;
      return position;
    });
    const { top, bottom } = inset;
    reader.dataset.topInset = String(top);
    const { state } = ctx;
    const clamp = (offset: number) =>
      Math.max(-top, Math.min(offset, paddingTop + totalSize + paddingBottom + bottom - height));
    const firstLayout = state.positions.length === 0;
    state.scroll = reader.scrollTop;
    const rawTop = state.scroll - paddingTop;
    state.idsInView = state.idCache.filter(
      (key, index) =>
        state.positions[index]! + state.sizesKnown.get(key)! > rawTop &&
        state.positions[index]! < rawTop + height,
    );
    state.previousIndexByKey = state.indexByKey;
    state.indexByKey = new Map(keys.map((key, index) => [key, index]));
    const restore =
      firstLayout || state.props.data === data ? undefined : nativeList.prepareMVCP(ctx, true);
    state.positions.splice(0, state.positions.length, ...positions);
    Object.assign(state, { sizesKnown: sizes, totalSize, idCache: keys });
    state.props.data = data;
    state.props.keyExtractor = keyExtractor;
    if (firstLayout) {
      const {
        index,
        viewOffset = 0,
        viewPosition = 0,
      } = initialScrollIndex ?? { index: 0, viewOffset: paddingTop };
      reader.scrollTop = clamp(
        paddingTop +
          positions[index]! -
          top -
          viewOffset -
          viewPosition * (height - top - bottom - sizes.get(keys[index]!)!),
      );
      reader.dataset.initialScrollTop = String(reader.scrollTop);
    } else {
      restore?.();
      reader.scrollTop = clamp(reader.scrollTop);
    }
    const start = reader.scrollTop + top - paddingTop;
    const index = positions.findIndex(
      (position, index) => position + sizes.get(keys[index]!)! - separatorAt(index) > start,
    );
    const visible = data[index];
    reader.textContent = typeof visible === "string" ? visible : (visible?.text ?? "");
  }
  return { ref, layout };
}

import { FileMarkdownPreview } from "./FileMarkdownPreview";
import { SourceFileSurface } from "./SourceFileSurface";
import {
  createFileViewerStore,
  fileTabScope,
  openFile,
  type FileReadingPosition,
} from "./file-viewer-state";

function setup(
  wrap: boolean,
  options?: {
    readonly savePosition?: (position: FileReadingPosition) => void;
    readonly captureViewport?: () => Promise<NativeViewportSample | null>;
    readonly statelessMarkdown?: boolean;
    readonly markdownListReady?: boolean;
  },
) {
  vi.useFakeTimers();
  const expoGlobal = {
    getViewConfig: () => ({ validAttributes: { viewportCaptureId: !!options?.captureViewport } }),
  };
  vi.stubGlobal("expo", expoGlobal);
  settings.wrap = wrap;
  settings.markdownListReady = options?.markdownListReady ?? true;
  settings.captureViewport = options?.captureViewport;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  let saved: FileReadingPosition | undefined;
  const onPositionChange = (position: FileReadingPosition) => {
    saved = position;
    options?.savePosition?.(position);
  };
  return {
    async render(
      rows: number,
      opening: { initialLine?: number; position?: { line: number; offset: number } },
      revised = false,
    ) {
      const contents = Array.from(
        { length: rows },
        (_, i) => `row ${i}${revised ? " revised" : ""}`,
      ).join("\n");
      await act(async () =>
        root.render(
          <SourceFileSurface
            contents={contents}
            path="source.ts"
            {...opening}
            onPositionChange={onPositionChange}
          />,
        ),
      );
      await act(async () => vi.advanceTimersToNextFrame());
    },
    async renderMarkdown(
      markdown: string,
      position?: FileReadingPosition,
      previewRequest?: () => void,
      headerInsetTop?: number,
    ) {
      await act(async () =>
        root.render(
          <FileMarkdownPreview
            cwd="/repo"
            environmentId={EnvironmentId.make("env")}
            relativePath="README.md"
            threadId={null}
            markdown={markdown}
            headerInsetTop={headerInsetTop}
            position={position}
            previewRequest={previewRequest}
            captured={options?.statelessMarkdown}
            onPositionChange={options?.statelessMarkdown ? undefined : onPositionChange}
          />,
        ),
      );
    },
    get viewport() {
      return container.querySelector<HTMLDivElement>("[data-reader]")!;
    },
    get saved() {
      return saved;
    },
    beginScroll() {
      act(() => this.viewport.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
    },
    endScroll() {
      act(() => this.viewport.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })));
      return saved;
    },
    settle() {
      this.beginScroll();
      return this.endScroll();
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      container.remove();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    },
  };
}

it("restores wrapped source near the bottom with the platform's effective insets", async () => {
  using screen = setup(true);
  await screen.render(60, { position: { line: 36, offset: 0 } });
  expect(screen.viewport.scrollTop).toBe(Platform.OS === "ios" ? 634 : 604);
});

function markdownBody(extra = 0, newline = "\n") {
  return Array.from(
    { length: 500 },
    (_, i) => `${i}: ${"text ".repeat(40)}${i === 135 || i === 136 ? "x".repeat(extra) : ""}`,
  ).join(newline.repeat(2));
}

function sourceTop(line: number, offset = 0) {
  return 8 + (line - 1) * 20 + offset - (Platform.OS === "ios" ? 74 : 0);
}

it.each(["\n", "\r"])(
  "keeps the same Markdown piece when earlier pieces split (%j)",
  async (newline) => {
    using screen = setup(true);
    const piece = splitMarkdown(markdownBody()).pieces[8];
    expect(piece?.text).toMatch(/^144: /);
    const revised = splitMarkdown(markdownBody(1000)).pieces;
    expect(revised[8]?.text).toMatch(/^135: /);
    expect(revised[9]).toEqual(piece);

    await screen.renderMarkdown(markdownBody(0, newline), { line: 289, offset: -7 });
    const reader = screen.viewport;
    expect(reader.textContent?.slice(0, 5)).toBe("144: ");
    const before = reader.scrollTop;
    screen.beginScroll();
    await screen.renderMarkdown(markdownBody(1000, newline), { line: 1, offset: 0 });
    expect(screen.viewport === reader).toBe(true);
    expect(reader.textContent?.slice(0, 5)).toBe("144: ");
    expect(reader.scrollTop - before).toBe(20);
    expect(screen.endScroll()).toEqual({ line: 289, offset: -7, renderer: "markdown" });
  },
);

it("waits for a large file's pieces to reach the saved line, then for a whole refreshed file", async () => {
  using screen = setup(true);
  let now = 0;
  // Every slice runs out of time after one piece.
  vi.spyOn(performance, "now").mockImplementation(() => (now += 1_000));
  await screen.renderMarkdown(markdownBody(), { line: 289, offset: 7 });
  expect(screen.viewport).toBeNull();
  for (let slice = 0; slice < 10; slice++) await act(async () => vi.advanceTimersByTime(1));
  const reader = screen.viewport;
  expect(reader.textContent).toMatch(/^144: /);
  const anchor = screen.settle();

  await act(async () => vi.runAllTimers());
  expect(screen.viewport).toBe(reader);
  expect(screen.settle()).toEqual(anchor);

  await screen.renderMarkdown(markdownBody(1000), anchor);
  expect(screen.settle()).toEqual(anchor);
  await act(async () => vi.runAllTimers());
  expect(screen.viewport).toBe(reader);
  expect(reader.textContent).toMatch(/^144: /);
  expect(screen.settle()).toEqual(anchor);
});

it.each([
  { line: 1, offset: -18, shift: 0 },
  { line: 999, offset: 0, shift: 20 },
])("preserves the Markdown viewport at the edge (line $line)", async ({ line, offset, shift }) => {
  using screen = setup(true);
  await screen.renderMarkdown(markdownBody(), { line, offset });
  const before = screen.viewport.scrollTop;
  const anchor = screen.settle();
  await screen.renderMarkdown(markdownBody(1000), anchor);
  expect(screen.viewport.scrollTop - before).toBe(shift);
  expect(screen.settle()).toEqual(anchor);
});

it("restores Markdown offsets after a deliberate return from the oversized fallback", async () => {
  using screen = setup(true);
  const body = markdownBody();
  const fallback = `${body}\n\n\`\`\`\n${"x".repeat(128 * 1024)}\n\`\`\``;
  const line = 289;
  await screen.renderMarkdown(body, { line, offset: 7 });
  const restoredMarkdown = screen.viewport.scrollTop;
  expect(screen.viewport.textContent).toMatch(/^144: /);
  const markdownAnchor = screen.settle();

  await screen.renderMarkdown(fallback, markdownAnchor);
  expect(screen.viewport.dataset.reader).toBe("source");
  expect(screen.viewport.scrollTop).toBe(sourceTop(line));
  const unchanged = screen.settle();
  expect(unchanged).toEqual(markdownAnchor);
  await screen.renderMarkdown(body, unchanged);
  expect(screen.viewport.dataset.reader).toBe("source");
  await screen.renderMarkdown(body, unchanged, () => {});
  expect(screen.viewport.textContent).toMatch(/^144: /);
  expect(screen.viewport.scrollTop).toBe(restoredMarkdown);

  await screen.renderMarkdown(fallback, markdownAnchor);
  screen.viewport.scrollTop = sourceTop(line, 4);
  const sourceAnchor = screen.settle();
  expect(sourceAnchor).toEqual({ line, offset: 4, renderer: "source" });
  await screen.renderMarkdown(body, sourceAnchor, () => {});
  expect(screen.viewport.textContent).toMatch(/^144: /);
  expect(screen.viewport.scrollTop).toBe(restoredMarkdown - 7);
});

const fence = (width: number) =>
  ["```", ...Array.from({ length: 298 }, (_, i) => `${i + 2}: ${"x".repeat(width)}`), "```"].join(
    "\n",
  );

it.each([
  {
    opening: "a saved position",
    saved: { line: 1, offset: -18, renderer: "markdown" } as const,
    headerInsetTop: undefined,
    offset: 7,
  },
  { opening: "no saved position", saved: undefined, headerInsetTop: undefined, offset: 7 },
  { opening: "a partial-file banner", saved: undefined, headerInsetTop: 0, offset: 267 },
])(
  "opens oversized source at the live Markdown line during a deferred refresh with $opening",
  async ({ saved, headerInsetTop, offset }) => {
    using screen = setup(true);
    const body = markdownBody();
    const live = { line: 289, offset, renderer: "markdown" } as const;
    const normalTopInset = String(Platform.OS === "ios" ? 74 : 0);
    expect(splitMarkdown(body).pieces[8]?.text).toMatch(/^144: /);
    await screen.renderMarkdown(body, live, undefined, headerInsetTop);
    const reader = screen.viewport;
    const liveScrollTop = reader.scrollTop;
    if (headerInsetTop === 0) {
      expect(reader.dataset.topInset).toBe("0");
      await screen.renderMarkdown(body, live);
      expect(screen.viewport).toBe(reader);
      expect(reader.dataset.topInset).toBe(normalTopInset);
    }
    await screen.render(10, {});
    await screen.renderMarkdown(body, saved, undefined, headerInsetTop);
    const markdownReader = screen.viewport;
    expect(markdownReader.textContent).toMatch(/^0: /);

    const response = Promise.withResolvers<string>();
    const refresh = response.promise.then((markdown) => screen.renderMarkdown(markdown, saved));
    screen.beginScroll();
    screen.viewport.scrollTop = liveScrollTop;
    expect(screen.saved).toBeUndefined();
    const oversized = `${body}\n\n${fence(510)}`;
    expect(splitMarkdown(oversized).tooLarge).toBe(true);
    response.resolve(oversized);
    await refresh;

    expect(screen.saved).toEqual(live);
    expect(markdownReader.dataset.topInset).toBe(headerInsetTop === 0 ? "0" : normalTopInset);
    expect(screen.viewport.dataset.reader).toBe("source");
    expect(screen.viewport.dataset.topInset).toBe(normalTopInset);
    expect(screen.viewport.dataset.initialScrollTop).toBe(String(sourceTop(live.line)));
    expect(screen.viewport.textContent).toMatch(/^144: /);
  },
);

it("opens oversized source at the saved line when Markdown's viewport is unavailable", async () => {
  using screen = setup(true, { markdownListReady: false });
  const saved = { line: 81, offset: 7, renderer: "markdown" } as const;
  await screen.renderMarkdown(markdownBody(), saved);
  expect(screen.viewport.dataset.reader).toBe("markdown");
  await screen.renderMarkdown(fence(510), saved);
  expect(screen.viewport.dataset.reader).toBe("source");
  expect(screen.viewport.dataset.initialScrollTop).toBe(String(sourceTop(saved.line)));
});

it("opens oversized source without requiring position tracking for captured documents", async () => {
  using screen = setup(true, { statelessMarkdown: true });
  const body = markdownBody();
  await screen.renderMarkdown(body);
  expect(screen.viewport.dataset.reader).toBe("markdown");
  screen.viewport.scrollTop += 500;
  await screen.renderMarkdown(`${body}\n\n${fence(510)}`);
  expect(screen.viewport.dataset.reader).toBe("source");
  expect(screen.viewport.textContent).toMatch(/^0: /);
});

it("keeps a source reader mounted when a deferred refresh finishes during momentum", async () => {
  using screen = setup(true);
  const top = { line: 1, offset: 0, renderer: "source" } as const;
  await screen.renderMarkdown(fence(510), top);
  const reader = screen.viewport;
  const response = Promise.withResolvers<string>();
  const refresh = response.promise.then((markdown) => screen.renderMarkdown(markdown, top));
  screen.beginScroll();
  reader.scrollTop = sourceTop(150, 4);
  response.resolve(fence(200));
  await refresh;
  expect(screen.viewport.dataset.reader).toBe("source");
  expect(screen.viewport).toBe(reader);
  expect(reader.scrollTop).toBe(sourceTop(150, 4));
  expect(reader.textContent).toMatch(/^150: /);
  expect(screen.endScroll()).toEqual({ line: 150, offset: 4, renderer: "source" });
  await screen.render(10, {});
  await screen.renderMarkdown(fence(200), top);
  expect(screen.viewport.dataset.reader).toBe("source");
});

it("keeps the explicit Markdown opening when a delayed native source sample arrives", async () => {
  const sample = Promise.withResolvers<NativeViewportSample>();
  const captureViewport = vi.fn(() => sample.promise);
  using screen = setup(false, { captureViewport });
  const source = { line: 150, offset: 4, renderer: "source" } as const;
  await screen.renderMarkdown(fence(200), source);
  await screen.renderMarkdown(fence(200), source, () => {});
  expect(captureViewport).toHaveBeenCalledOnce();
  expect(screen.saved).toEqual({ line: 1, offset: 0, renderer: "markdown" });
  await act(async () => sample.resolve({ rowIndex: 150, offset: 9, sequence: 1 }));
  expect(screen.saved).toEqual({ line: 1, offset: 0, renderer: "markdown" });
});

it("persists a successful explicit Preview without a scroll, but not an oversized attempt", async () => {
  let persisted: string | undefined;
  const createStore = () =>
    createFileViewerStore({
      load: async () => (persisted ? [persisted] : []),
      write: async (entry) => {
        persisted = JSON.stringify(entry);
      },
      clear: async () => {},
    });
  const scope = fileTabScope(EnvironmentId.make("env"), "/repo", null);
  const path = "README.md";
  const store = createStore();
  await store.hydrate();
  store.updateTabs(scope, (files) => openFile(files, path));
  let write = store.startPositionCapture(scope, path)!;
  using screen = setup(true, { savePosition: (position) => write(position) });
  const savedPosition = () => store.tabs(scope).tabs.find((tab) => tab.path === path)?.position;
  const oversized = fence(510);
  const renderable = fence(200);
  expect(splitMarkdown(oversized).tooLarge).toBe(true);
  expect(splitMarkdown(renderable)).toMatchObject({ tooLarge: false, pieces: [{ lines: 300 }] });

  await screen.renderMarkdown(oversized);
  const reader = screen.viewport;
  reader.scrollTop = sourceTop(150, 4);
  const saved = screen.settle();
  const attemptedPreview = () => {};
  await screen.renderMarkdown(oversized, saved, attemptedPreview);
  expect(screen.viewport).toBe(reader);
  expect(savedPosition()).toEqual({ line: 150, offset: 4, renderer: "source" });
  await screen.renderMarkdown(renderable, saved, attemptedPreview);
  expect(screen.viewport.dataset.reader).toBe("source");
  expect(screen.viewport).toBe(reader);
  expect(reader.textContent).toMatch(/^150: /);
  expect(reader.scrollTop).toBe(sourceTop(150, 4));

  await screen.render(10, {});
  await screen.renderMarkdown(renderable, saved);
  expect(screen.viewport.dataset.reader).toBe("source");
  expect(screen.viewport.textContent).toMatch(/^150: /);
  expect(screen.viewport.scrollTop).toBe(sourceTop(150, 4));
  expect(saved).toEqual({ line: 150, offset: 4, renderer: "source" });

  await screen.renderMarkdown(renderable, saved, () => {});
  expect(screen.viewport.dataset.reader).toBe("markdown");
  expect(screen.viewport.textContent?.startsWith("```\n2: ")).toBe(true);
  expect(savedPosition()).toEqual({ line: 1, offset: 0, renderer: "markdown" });

  store.updateTabs(scope, (files) => openFile(files, "src.ts"));
  await screen.render(10, {});
  store.updateTabs(scope, (files) => openFile(files, path));
  write = store.startPositionCapture(scope, path)!;
  await screen.renderMarkdown(renderable, savedPosition());
  expect(screen.viewport.dataset.reader).toBe("markdown");
  await store.flush();

  const reopened = createStore();
  await reopened.hydrate();
  await screen.render(10, {});
  await screen.renderMarkdown(renderable, reopened.tabs(scope).tabs[0]?.position);
  expect(screen.viewport.dataset.reader).toBe("markdown");
  expect(screen.viewport.textContent?.startsWith("```\n2: ")).toBe(true);
});

it("does not replay a line reveal when file contents change on a legacy binary", async () => {
  using screen = setup(false);
  await screen.render(500, { initialLine: 120 });
  const reader = screen.viewport;
  expect(reader.scrollTop).toBeGreaterThan(2000);
  await screen.render(500, {});
  expect(screen.viewport).toBe(reader);
  const reading = reader.scrollTop + 350;
  reader.scrollTop = reading;
  await screen.render(500, {}, true);
  expect(reader.textContent).toMatch(/^row \d+ revised$/);
  expect(reader.scrollTop).toBe(reading);
});
