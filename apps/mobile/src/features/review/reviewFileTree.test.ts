import { describe, expect, it } from "vite-plus/test";
import { buildReviewFileTreeRows } from "./reviewFileTree";

const file = (id: string, path: string) => ({ id, path, additions: 1, deletions: 2 });

describe("buildReviewFileTreeRows", () => {
  it("groups changes by directory without losing duplicate paths or file-to-directory changes", () => {
    const first = file("first", "src/utils/index.ts");
    const duplicate = file("duplicate", "src/utils/index.ts");
    const replaced = file("replaced", "src/utils");
    const root = file("root", "README.md");

    expect(buildReviewFileTreeRows([first, root, duplicate, replaced], new Set())).toEqual([
      { kind: "directory", path: "src", name: "src", depth: 0, expanded: true },
      { kind: "directory", path: "src/utils", name: "utils", depth: 1, expanded: true },
      { kind: "file", file: first, name: "index.ts", depth: 2 },
      { kind: "file", file: duplicate, name: "index.ts", depth: 2 },
      { kind: "file", file: replaced, name: "utils", depth: 1 },
      { kind: "file", file: root, name: "README.md", depth: 0 },
    ]);
  });

  it("hides only the descendants of collapsed directories", () => {
    const sibling = file("visible", "src/index.ts");
    expect(
      buildReviewFileTreeRows(
        [file("hidden", "src/utils/index.ts"), sibling],
        new Set(["src/utils"]),
      ),
    ).toEqual([
      { kind: "directory", path: "src", name: "src", depth: 0, expanded: true },
      { kind: "directory", path: "src/utils", name: "utils", depth: 1, expanded: false },
      { kind: "file", file: sibling, name: "index.ts", depth: 1 },
    ]);
  });
});
