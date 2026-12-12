import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  closeFile,
  closeOtherFiles,
  createFileViewerStore,
  decodeFileViewerEntry,
  emptyOpenFiles,
  fileTabScope,
  fileViewerEntryKey,
  openFile,
  treeScope,
} from "./file-viewer-state";

const environmentId = EnvironmentId.make("remote");
const scope = fileTabScope(environmentId, "/repo", ThreadId.make("thread"));

it("keeps open order and evicts the least recently viewed tab", () => {
  const paths = Array.from({ length: 12 }, (_, index) => `file-${index}.ts`);
  const files = paths.reduce(openFile, emptyOpenFiles);
  const revisited = openFile(files, paths[0]!);
  expect(revisited.tabs).toBe(files.tabs);
  expect(revisited.activePath).toBe(paths[0]);
  const withNew = openFile(revisited, "new.ts");
  expect(withNew.tabs.map(({ path }) => path)).toEqual([paths[0], ...paths.slice(2), "new.ts"]);
});

it("closes a tab to its neighbor, discards its settings and closes the last tab", () => {
  const files = ["a.ts", "b.ts", "c.ts", "b.ts"].reduce(openFile, emptyOpenFiles);
  const next = closeFile(files, "b.ts");
  expect(next.activePath).toBe("c.ts");
  expect(openFile(next, "b.ts").tabs.at(-1)).toEqual({ path: "b.ts" });
  const only = closeOtherFiles(next, "c.ts");
  expect(only.tabs).toEqual([{ path: "c.ts" }]);
  expect(closeFile(only, "c.ts")).toEqual(emptyOpenFiles);
});

describe("file viewer state", () => {
  it.each([
    { changeWhileHidden: false, expanded: [], case: "keeps a manually collapsed ancestor" },
    { changeWhileHidden: true, expanded: ["docs"], case: "reveals a tab selected while hidden" },
  ])("$case after hydration", async ({ changeWhileHidden, expanded }) => {
    const saved = new Map<string, string>();
    const makeStore = () =>
      createFileViewerStore({
        load: async () => [...saved.values()],
        write: async (entry, remove) => {
          const key = fileViewerEntryKey(entry);
          if (remove) saved.delete(key);
          else saved.set(key, JSON.stringify(entry));
        },
        clear: async () => saved.clear(),
      });
    const workspace = treeScope(environmentId, "/repo");
    const a = "src/a.ts";
    const b = "docs/b.md";
    const store = makeStore();
    await store.hydrate();
    store.updateTabs(scope, (files) => openFile(files, a));
    store.updateTab(scope, a, (tab) => ({ ...tab, position: { line: 300, offset: 7 } }));
    store.updateTabs(scope, (files) => openFile(files, b));
    const capture = store.startPositionCapture(scope, b)!;
    capture({ line: 150, offset: 4, renderer: "markdown" });
    capture({ line: 150, offset: 4, renderer: "source" });
    const pdf = "docs/manual.pdf";
    store.updateTabs(scope, (files) => openFile(files, pdf));
    const capturePdf = store.startPositionCapture(scope, pdf)!;
    capturePdf(7);
    capturePdf(0);
    store.updateTabs(scope, (files) => openFile(files, a));
    store.updateTree(workspace, (tree) => ({ ...tree, anchor: { path: "src", offset: -8 } }));
    store.revealTreeSelection(workspace, scope, a, ["src"], () => true);
    expect(store.tree(workspace).expandedPaths).toEqual(new Set(["src"]));
    store.updateTree(workspace, (tree) => ({ ...tree, expandedPaths: new Set() }));
    if (changeWhileHidden) store.updateTabs(scope, (files) => openFile(files, b));
    await store.flush();

    const reopened = makeStore();
    await reopened.hydrate();
    expect(reopened.tabs(scope)).toMatchObject({
      activePath: changeWhileHidden ? b : a,
      tabs: [
        { path: a, position: { line: 300, offset: 7 } },
        { path: b, position: { line: 150, offset: 4, renderer: "source" } },
        { path: pdf, pdfPage: 7 },
      ],
    });
    reopened.revealTreeSelection(
      workspace,
      scope,
      changeWhileHidden ? b : a,
      [changeWhileHidden ? "docs" : "src"],
      () => true,
    );
    expect(reopened.tree(workspace).anchor).toEqual({ path: "src", offset: -8 });
    expect(reopened.tree(workspace).expandedPaths).toEqual(new Set(expanded));
    await reopened.flush();
  });

  it("lets an interrupted tab finish saving until it is reopened or closed", async () => {
    const store = createFileViewerStore({
      load: async () => [],
      write: async () => {},
      clear: async () => {},
    });
    await store.hydrate();
    store.updateTabs(scope, (files) => openFile(files, "a.ts"));
    const onDeparture = store.startPositionCapture(scope, "a.ts")!;
    store.updateTabs(scope, (files) => openFile(files, "b.ts"));
    onDeparture({ line: 300, offset: 7 });
    expect(store.tabs(scope)).toMatchObject({
      activePath: "b.ts",
      tabs: [{ path: "a.ts", position: { line: 300, offset: 7 } }, { path: "b.ts" }],
    });
    store.updateTabs(scope, (files) => openFile(files, "a.ts"));
    const nextOpening = store.startPositionCapture(scope, "a.ts")!;
    nextOpening({ line: 400, offset: 4 });
    onDeparture({ line: 200, offset: 3 });
    expect(store.tabs(scope).tabs[0]?.position?.line).toBe(400);
    store.updateTabs(scope, (files) => closeFile(files, "a.ts"));
    nextOpening({ line: 500, offset: 0 });
    expect(store.tabs(scope).tabs).toEqual([{ path: "b.ts" }]);
    store.updateTabs(scope, (files) => openFile(files, "a.ts"));
    nextOpening({ line: 600, offset: 0 });
    expect(store.tabs(scope).tabs.at(-1)).toEqual({ path: "a.ts" });
    await store.flush();
  });

  it("coalesces settled positions, bounds scopes and ignores corrupt persisted shapes", async () => {
    const saved = new Map<string, string>();
    let writes = 0;
    const store = createFileViewerStore({
      load: async () => [...saved.values(), "{", '{"tabs":[]}'],
      write: async (entry, remove) => {
        const key = fileViewerEntryKey(entry);
        saved.delete(key);
        if (!remove) saved.set(key, JSON.stringify(entry));
        writes++;
      },
      clear: async () => saved.clear(),
    });
    expect(store.isReady()).toBe(false);
    await store.hydrate();
    store.updateTabs(scope, (files) => openFile(files, "a.ts"));
    for (const line of [3, 53, 300]) {
      store.updateTab(scope, "a.ts", (tab) => ({ ...tab, position: { line, offset: 5 } }));
    }
    expect(writes).toBe(0);
    await store.flush();
    expect(writes).toBe(1);
    expect(decodeFileViewerEntry([...saved.values()][0]!)?.value).toMatchObject({
      activePath: "a.ts",
      tabs: [{ path: "a.ts", position: { line: 300, offset: 5 } }],
    });
    const workspaces = Array.from({ length: 9 }, (_, index) =>
      treeScope(environmentId, `/repo-${index}`),
    );
    for (const workspace of workspaces) {
      store.updateTree(workspace, (tree) => ({
        ...tree,
        expandedPaths: new Set(Array.from({ length: 140 }, (_, index) => `path-${index}`)),
      }));
    }
    for (let index = 0; index < 50; index++) {
      store.updateTabs(
        fileTabScope(environmentId, "/repo", ThreadId.make(`thread-${index}`)),
        (files) => openFile(files, "a.ts"),
      );
    }
    await store.flush();
    expect(store.tabs(scope).tabs).toHaveLength(0);
    expect(store.tree(workspaces[0]!).expandedPaths.size).toBe(0);
    expect([...store.tree(workspaces[1]!).expandedPaths]).toEqual(
      Array.from({ length: 128 }, (_, index) => `path-${index + 12}`),
    );
    expect(saved.size).toBe(58);
  });
});
