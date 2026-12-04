import { EnvironmentId, type ProjectEntry } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { COMPOSER_MENTION_DRAG_TYPE } from "~/components/chat/composerMentionDrag";
import { render } from "../../../test/render";
import FileBrowserPanel from "./FileBrowserPanel";

const entries: readonly ProjectEntry[] = [
  { path: "src", kind: "directory" },
  { path: "README.md", kind: "file" },
];
const loadingDirectories: ReadonlySet<string> = new Set();
const directory: {
  entries: readonly ProjectEntry[];
  load: () => Promise<void>;
  refresh: () => void;
  revalidate: (directoryPath: string) => void;
  ready: boolean;
  error: null;
  isPending: boolean;
  loadingDirectories: ReadonlySet<string>;
} = {
  entries,
  load: () => Promise.resolve(),
  refresh: () => {},
  revalidate: () => {},
  ready: true,
  error: null,
  isPending: false,
  loadingDirectories,
};
const pathSearch = {
  entries: [] as readonly ProjectEntry[],
  isPending: false,
  error: null,
  truncated: false,
  refresh: () => {},
};

vi.mock("./useDirectoryEntries", () => ({ useDirectoryEntries: () => directory }));
vi.mock("~/state/queries", () => ({ useProjectPathSearch: () => pathSearch }));
vi.mock("~/fileContextMenu", () => ({
  useFileContextMenu: () => ({ buildItems: () => [], activate: () => Promise.resolve() }),
}));
const downloadFile = vi.fn();
vi.mock("./useFileDownload", () => ({ useFileDownload: () => downloadFile }));
vi.mock("~/hooks/useWorkspaceMutationRefresh", () => ({ useWorkspaceMutationRefresh: () => {} }));

function findTreeRow(path: string): HTMLElement | null {
  for (const host of document.querySelectorAll("*")) {
    const row = host.shadowRoot?.querySelector<HTMLElement>(`[data-item-path="${path}"]`);
    if (row) return row;
  }
  return null;
}

function withDirectoryListing(listing: readonly ProjectEntry[]): Disposable {
  directory.entries = listing;
  return {
    [Symbol.dispose]: () => {
      directory.entries = entries;
      directory.ready = true;
    },
  };
}

describe("FileBrowserPanel", () => {
  it("dragging a file row carries a composer mention without opening it, and dragend releases it", async () => {
    const onOpenFile = vi.fn();
    await using _screen = await render(
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={onOpenFile}
        workspaceMutationId={null}
      />,
    );
    await vi.waitFor(() => expect(findTreeRow("README.md")).not.toBeNull());
    const row = findTreeRow("README.md")!;

    const dataTransfer = new DataTransfer();
    row.dispatchEvent(
      new DragEvent("dragstart", { bubbles: true, cancelable: true, composed: true, dataTransfer }),
    );
    // The tree selects the row the drag picked up; mid-drag that must not open it.
    row.click();
    await vi.waitFor(() => expect(row.getAttribute("aria-selected")).toBe("true"));

    expect(dataTransfer.getData(COMPOSER_MENTION_DRAG_TYPE)).toContain("README.md");
    expect(onOpenFile).not.toHaveBeenCalled();

    row.dispatchEvent(new DragEvent("dragend", { bubbles: true, composed: true, dataTransfer }));
    await vi.waitFor(() => expect(row.getAttribute("aria-selected")).not.toBe("true"));

    row.click();
    await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledTimes(1));

    // The selection stays put, so reopening the selected file must not depend on a selection change.
    row.click();
    await vi.waitFor(() => expect(onOpenFile).toHaveBeenCalledTimes(2));
  });

  it("search keeps typed spaces and casing while filtering", async () => {
    using _listing = withDirectoryListing([...entries, { path: "my notes.md", kind: "file" }]);
    await using _screen = await render(
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo-search-spaces"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={() => {}}
        workspaceMutationId={null}
      />,
    );
    const search = page.getByRole("searchbox", { name: "Search repo files" });
    await userEvent.type(search, "My notes");

    await expect.element(search).toHaveValue("My notes");
    await vi.waitFor(() => {
      expect(findTreeRow("my notes.md")).not.toBeNull();
      expect(findTreeRow("README.md")).toBeNull();
    });
  });

  it("keeps an open search accurate when a very large folder listing arrives", async () => {
    const renderPanel = () => (
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo-large-folder-3"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={() => {}}
        workspaceMutationId={null}
      />
    );
    using _listing = withDirectoryListing([
      ...entries,
      { path: "lib", kind: "directory" },
      { path: "lib/generated-existing.ts", kind: "file" },
    ]);
    await using screen = await render(renderPanel());
    const search = page.getByRole("searchbox", { name: "Search repo files" });
    await userEvent.fill(search, "generated-");
    await vi.waitFor(() => expect(findTreeRow("lib/generated-existing.ts")).not.toBeNull());

    directory.entries = [
      ...directory.entries,
      ...Array.from({ length: 2_000 }, (_, index): ProjectEntry => {
        const name = String((index * 7_919) % 2_000).padStart(4, "0");
        return { path: `src/generated-${name}.ts`, kind: "file" };
      }),
    ];
    await screen.rerender(renderPanel());

    await vi.waitFor(() => expect(findTreeRow("src/generated-0000.ts")).not.toBeNull());
    expect(findTreeRow("lib/generated-existing.ts")).not.toBeNull();
    await expect.element(search).toHaveValue("generated-");
  });

  it("shows fuzzy matches from loaded directories and the workspace index", async () => {
    using _listing = withDirectoryListing([
      ...entries,
      { path: "src/variants.yaml", kind: "file" },
    ]);
    const previousSearchEntries = pathSearch.entries;
    using _search = { [Symbol.dispose]: () => (pathSearch.entries = previousSearchEntries) };
    pathSearch.entries = [{ path: "unloaded/generated/variation.yaml", kind: "file" }];
    const onOpenFile = vi.fn();
    await using _screen = await render(
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo-fuzzy-files"
        projectName="repo"
        selectedPath="README.md"
        selectedPathRevealId={1}
        onOpenFile={onOpenFile}
        workspaceMutationId={null}
      />,
    );
    await vi.waitFor(() =>
      expect(findTreeRow("README.md")?.getAttribute("aria-selected")).toBe("true"),
    );

    const search = page.getByRole("searchbox", { name: "Search repo files" });
    await userEvent.fill(search, "vrnts");
    await vi.waitFor(() => expect(findTreeRow("src/variants.yaml")).not.toBeNull());
    expect(findTreeRow("unloaded/generated/variation.yaml")).not.toBeNull();
    expect(findTreeRow("README.md")).toBeNull();

    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() =>
      expect(findTreeRow("README.md")?.getAttribute("aria-selected")).toBe("true"),
    );
    expect(findTreeRow("src/")?.getAttribute("aria-expanded")).toBe("false");
    expect(onOpenFile).not.toHaveBeenCalled();
  });

  it("keeps expanded folders when the panel remounts", async () => {
    const panel = () => (
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={() => {}}
        workspaceMutationId={null}
      />
    );
    {
      await using _first = await render(panel());
      await vi.waitFor(() => expect(findTreeRow("src/")).not.toBeNull());
      findTreeRow("src/")!.click();
      await vi.waitFor(() =>
        expect(findTreeRow("src/")!.getAttribute("aria-expanded")).toBe("true"),
      );
    }

    using revalidate = vi.spyOn(directory, "revalidate");
    await using _second = await render(panel());
    await vi.waitFor(() => expect(findTreeRow("src/")).not.toBeNull());
    await vi.waitFor(() => expect(findTreeRow("src/")!.getAttribute("aria-expanded")).toBe("true"));

    // Refresh revalidates the folders behind the rows on screen: the open one and the root.
    // The tree can render its rows again at any time, so compare folders, not calls.
    revalidate.mockClear();
    await userEvent.click(page.getByRole("button", { name: "Refresh workspace files" }));
    expect(new Set(revalidate.mock.calls.flat())).toEqual(new Set(["src", ""]));
  });

  it("opens a chain of single folders from one click and keeps it closed once closed", async () => {
    const chain: readonly ProjectEntry[] = [
      { path: "tests", kind: "directory" },
      { path: "tests/edit", kind: "directory" },
      { path: "tests/edit/unit", kind: "directory" },
      { path: "tests/edit/unit/a.ts", kind: "file" },
    ];
    const panel = () => (
      <FileBrowserPanel
        environmentId={EnvironmentId.make("env-files")}
        cwd="/repo-single-folder-chain"
        projectName="repo"
        selectedPath={null}
        selectedPathRevealId={0}
        onOpenFile={() => {}}
        workspaceMutationId={null}
      />
    );
    using _listing = withDirectoryListing(chain.slice(0, 1));
    {
      await using screen = await render(panel());
      await vi.waitFor(() => expect(findTreeRow("tests/")).not.toBeNull());
      findTreeRow("tests/")!.click();
      await vi.waitFor(() =>
        expect(findTreeRow("tests/")!.getAttribute("aria-expanded")).toBe("true"),
      );
      for (const listed of [2, 3, 4]) {
        directory.entries = chain.slice(0, listed);
        await screen.rerender(panel());
      }
      await vi.waitFor(() => expect(findTreeRow("tests/edit/unit/a.ts")).not.toBeNull());

      findTreeRow("tests/edit/unit/")!.click();
      await vi.waitFor(() => expect(findTreeRow("tests/edit/unit/a.ts")).toBeNull());
      directory.entries = [...chain, { path: "tests/edit/unit/b.ts", kind: "file" }];
      await screen.rerender(panel());
      expect(findTreeRow("tests/edit/unit/")!.getAttribute("aria-expanded")).toBe("false");
    }

    directory.entries = [...chain, { path: "pkg", kind: "directory" }];
    await using remounted = await render(panel());
    await vi.waitFor(() => expect(findTreeRow("tests/edit/unit/")).not.toBeNull());
    expect(findTreeRow("tests/edit/unit/")!.getAttribute("aria-expanded")).toBe("false");

    // An ignored folder can hold tens of thousands of entries, so it still opens by hand.
    findTreeRow("pkg/")!.click();
    await vi.waitFor(() => expect(findTreeRow("pkg/")!.getAttribute("aria-expanded")).toBe("true"));
    directory.entries = [
      ...directory.entries,
      { path: "pkg/node_modules", kind: "directory", ignored: true },
    ];
    await remounted.rerender(panel());
    await vi.waitFor(() => expect(findTreeRow("pkg/node_modules/")).not.toBeNull());
    expect(findTreeRow("pkg/node_modules/")!.getAttribute("aria-expanded")).toBe("false");
  });
});
