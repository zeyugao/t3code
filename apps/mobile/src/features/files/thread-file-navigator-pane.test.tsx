import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { act, createContext, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { AppBarMenu } from "../../components/ui/AppBar.types";
import type { OpenFiles } from "./file-viewer-state";

const queries = vi.hoisted(() => [] as { cwd: string | null; searchQuery: string }[]);

vi.mock("@t3tools/client-runtime/state/filesystem", () => ({
  resolveFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false }),
}));
vi.mock("../../state/session", () => ({ environmentSession: { sessionStateAtom: () => null } }));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: () => ({ data: null, error: null }) }));
vi.mock("../../state/presentation", () => ({
  useEnvironmentConnection: () => ({ isReady: true, connection: null }),
}));
vi.mock("../settings/appearance/AppearancePreferencesProvider", () => ({
  useAppearancePreferences: () => ({ themeAppearance: "dark" }),
}));
vi.mock("./preload-workspace-file", () => ({ preloadWorkspaceFileContents: () => {} }));
vi.mock("./use-file-list-actions", () => ({ useFileListActions: () => undefined }));
vi.mock("./FileTreeBrowser", () => ({
  FileTreeBrowser: () => <section aria-label="Workspace files" />,
  OpenFileList: ({
    files,
    onSelect,
    onClose,
  }: {
    files: OpenFiles;
    onSelect: (path: string) => void;
    onClose: (path: string) => void;
  }) =>
    files.tabs.map(({ path }) => (
      <div key={path}>
        <button aria-pressed={path === files.activePath} onClick={() => onSelect(path)}>
          {path}
        </button>
        <button aria-label={`Close ${path}`} onClick={() => onClose(path)} />
      </div>
    )),
}));
vi.mock("../../components/ui/ScreenHeaderButton", () => ({
  ScreenHeaderButton: (props: {
    accessibilityLabel: string;
    selected: boolean;
    onPress: () => void;
  }) => (
    <button
      aria-label={props.accessibilityLabel}
      data-selected={props.selected}
      onClick={props.onPress}
    />
  ),
}));
vi.mock("./useFileTreeEntries", async () => {
  const { fileViewerStore, useTreeViewState } = await import("./file-viewer-store");
  const { treeScope } = await import("./file-viewer-state");
  await fileViewerStore.hydrate();
  return {
    useFileTreeEntries: (input: { cwd: string; environmentId: EnvironmentId }) => {
      const scope = treeScope(input.environmentId, input.cwd);
      const { searchQuery } = useTreeViewState(scope);
      queries.push({ cwd: input.cwd, searchQuery });
      return {
        searchQuery,
        refresh: () => {},
        setSearchQuery: (query: string) =>
          fileViewerStore.updateTree(scope, (current) => ({ ...current, searchQuery: query })),
      };
    },
  };
});
vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove() {} }) } }));
vi.mock("../layout/workspace-inspector-sheet", () => ({
  InspectorSheetContext: createContext<((then?: () => void) => void) | null>(null),
}));
vi.mock("../../persistence/file-edit-draft-persistence", () => ({
  fileEditDraftPersistence: { load: async () => [], write: async () => {}, clear: async () => {} },
}));
vi.mock("../../persistence/file-viewer-persistence", () => ({
  fileViewerPersistence: { load: async () => [], write: async () => {}, clear: async () => {} },
}));
vi.mock("../../components/ui/SheetPane", () => ({
  SheetPane: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../components/ui/AppBar", () => ({
  AppBar: (props: {
    menus?: ReadonlyArray<AppBarMenu>;
    search?: { value: string; onChangeText: (value: string) => void } | null;
    trailing?: ReactNode;
  }) => (
    <>
      {props.search && (
        <input
          value={props.search.value}
          onChange={(event) => props.search?.onChangeText(event.target.value)}
        />
      )}
      {props.trailing}
      {props.menus?.flatMap(({ items }) =>
        items.flatMap((item) =>
          "onPress" in item
            ? [
                <button key={item.id} onClick={item.onPress}>
                  {item.title}
                </button>,
              ]
            : [],
        ),
      )}
    </>
  ),
}));

import { ThreadFileNavigatorPane } from "./thread-file-navigator-pane";
import { fileEditDraftStore } from "./file-edit-draft-store";
import { emptyOpenFiles, fileTabScope, openFile } from "./file-viewer-state";
import { fileViewerStore } from "./file-viewer-store";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";

it("starts unfiltered when the mounted pane switches to another workspace", () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const render = (cwd: string) =>
    act(() =>
      root.render(
        <ThreadFileNavigatorPane
          cwd={cwd}
          environmentId={EnvironmentId.make("env")}
          projectName="Files"
          selectedPath={null}
          onSelectFile={() => {}}
          onSelectOpenFile={() => {}}
        />,
      ),
    );
  try {
    render("/first");
    const input = container.querySelector("input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "alpha",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(queries.at(-1)).toEqual({ cwd: "/first", searchQuery: "alpha" });

    render("/second");
    expect(queries.at(-1)).toEqual({ cwd: "/second", searchQuery: "" });
    expect(container.querySelector("input")!.value).toBe("");

    act(() => root.render(null));
    render("/first");
    expect(container.querySelector("input")!.value).toBe("alpha");
  } finally {
    act(() => root.unmount());
    container.remove();
  }
});

it("can reopen a kept draft even with no host files or tabs", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const environmentId = EnvironmentId.make("draft-host");
  const target = { environmentId, cwd: "/repo", relativePath: "deleted/config.ts" };
  await fileEditDraftStore.hydrate();
  const lease = fileEditDraftStore.claim(target);
  fileEditDraftStore.set(
    {
      target,
      base: { revision: "base", original: "", bom: false, crlf: false },
      text: "draft",
      caret: 0,
    },
    lease,
  );
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const open = vi.fn();
  try {
    act(() =>
      root.render(
        <ThreadFileNavigatorPane
          environmentId={environmentId}
          cwd="/repo"
          projectName="Files"
          onSelectFile={() => {}}
          onSelectOpenFile={open}
        />,
      ),
    );
    const draft = container.querySelector("button");
    expect(draft?.textContent).toBe("config.ts");
    act(() => draft?.click());
    expect(open).toHaveBeenCalledWith("deleted/config.ts");
  } finally {
    act(() => root.unmount());
    container.remove();
    await fileEditDraftStore.removeEnvironment(environmentId);
  }
});

it("lets the user choose or close tabs from the current thread", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const environmentId = EnvironmentId.make("open-files-host");
  const scope = fileTabScope(environmentId, "/repo", ThreadId.make("selected-thread"));
  const otherScope = fileTabScope(environmentId, "/repo", ThreadId.make("other-thread"));
  fileViewerStore.updateTabs(scope, (files) => openFile(openFile(files, "a.md"), "b.md"));
  fileViewerStore.updateTabs(otherScope, (files) => openFile(files, "other.md"));

  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const selectFile = vi.fn();
  const selectOpenFile = vi.fn();
  const closeSheet = vi.fn<(then?: () => void) => void>();
  try {
    act(() =>
      root.render(
        <InspectorSheetContext value={closeSheet}>
          <ThreadFileNavigatorPane
            environmentId={environmentId}
            cwd="/repo"
            projectName="Files"
            viewerScope={scope}
            onSelectFile={selectFile}
            onSelectOpenFile={selectOpenFile}
          />
        </InspectorSheetContext>,
      ),
    );
    const choices = () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>("button[aria-pressed]"));
    const toggle = (label: string) =>
      container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    const workspace = () => container.querySelector('[aria-label="Workspace files"]');
    expect(toggle("Browse files")?.dataset.selected).toBe("true");
    expect(workspace()).toBeNull();
    expect(container.querySelector("input")).toBeNull();
    expect(choices().map((button) => button.textContent)).toEqual(["a.md", "b.md"]);
    expect(choices().map((button) => button.getAttribute("aria-pressed"))).toEqual([
      "false",
      "true",
    ]);

    act(() => toggle("Browse files")?.click());
    expect(toggle("Show opened files")?.dataset.selected).toBe("false");
    expect(workspace()).not.toBeNull();
    expect(container.querySelector("input")).not.toBeNull();
    expect(choices()).toHaveLength(0);

    act(() => toggle("Show opened files")?.click());
    expect(toggle("Browse files")?.dataset.selected).toBe("true");
    act(() => fileViewerStore.updateTabs(scope, (files) => openFile(files, "a.md")));
    expect(choices().map((button) => button.textContent)).toEqual(["a.md", "b.md"]);
    expect(choices().map((button) => button.getAttribute("aria-pressed"))).toEqual([
      "true",
      "false",
    ]);
    expect(selectOpenFile).not.toHaveBeenCalled();

    act(() => choices()[0]?.click());
    expect(selectOpenFile).not.toHaveBeenCalled();
    closeSheet.mock.calls[0]?.[0]?.();
    expect(selectOpenFile).toHaveBeenCalledWith("a.md");
    expect(selectFile).not.toHaveBeenCalled();

    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Close b.md"]')?.click());
    expect(fileViewerStore.tabs(scope)).toMatchObject({ activePath: "a.md", recent: ["a.md"] });
    expect(fileViewerStore.tabs(otherScope).activePath).toBe("other.md");
    expect(container.querySelector('[aria-label="Close b.md"]')).toBeNull();
    expect(selectOpenFile).toHaveBeenCalledTimes(1);
    expect(closeSheet).toHaveBeenCalledTimes(1);

    act(() => root.render(null));
    act(() => fileViewerStore.updateTabs(scope, () => emptyOpenFiles));
    act(() =>
      root.render(
        <ThreadFileNavigatorPane
          environmentId={environmentId}
          cwd="/repo"
          projectName="Files"
          viewerScope={scope}
          onSelectFile={selectFile}
          onSelectOpenFile={selectOpenFile}
        />,
      ),
    );
    expect(toggle("Show opened files")?.dataset.selected).toBe("false");
    expect(workspace()).not.toBeNull();
  } finally {
    act(() => root.unmount());
    container.remove();
    await fileViewerStore.removeEnvironment(environmentId);
  }
});
