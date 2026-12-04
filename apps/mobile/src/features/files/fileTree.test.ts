import { expect, it } from "vite-plus/test";

import { buildFileTree, flattenFileTree } from "./fileTree";

it("preserves the depth of files inside expanded directories", () => {
  const nodes = buildFileTree([
    { kind: "file", path: "root/a/hidden.txt" },
    { kind: "file", path: "root/b/match.txt" },
    { kind: "file", path: "root/b/other.txt" },
    { kind: "file", path: "root/c/hidden.txt" },
    { kind: "file", path: "tail.txt" },
  ]);
  const expanded = new Set(["root", "root/a", "root/b", "root/c"]);
  const rows = flattenFileTree({ nodes, expanded }).map(
    ({ node, depth }) => `${depth}:${node.path}`,
  );
  expect(rows).toEqual([
    "0:root",
    "1:root/a",
    "2:root/a/hidden.txt",
    "1:root/b",
    "2:root/b/match.txt",
    "2:root/b/other.txt",
    "1:root/c",
    "2:root/c/hidden.txt",
    "0:tail.txt",
  ]);
  expect(flattenFileTree({ nodes, expanded: new Set() }).map(({ node }) => node.path)).toEqual([
    "root",
    "tail.txt",
  ]);
});
