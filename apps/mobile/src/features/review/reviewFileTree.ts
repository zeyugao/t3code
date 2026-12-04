import { buildFileTree, type FileTreeNode } from "../files/fileTree";

export interface ReviewNavigatorFile {
  readonly id: string;
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
}

interface ReviewFileRow {
  readonly kind: "file";
  readonly file: ReviewNavigatorFile;
  readonly name: string;
  readonly depth?: number;
}

export type ReviewFileNavigatorRow =
  | ReviewFileRow
  | {
      readonly kind: "directory";
      readonly path: string;
      readonly name: string;
      readonly depth: number;
      readonly expanded: boolean;
    };

export function buildReviewFileTreeRows(
  files: ReadonlyArray<ReviewNavigatorFile>,
  collapsedDirectories: ReadonlySet<string>,
): ReadonlyArray<ReviewFileNavigatorRow> {
  const filesByDirectory = new Map<string, ReviewFileRow[]>();
  for (const file of files) {
    const segments = file.path.split("/").filter(Boolean);
    const name = segments.pop() ?? file.path;
    const directory = segments.join("/");
    const row = { kind: "file", file, name } as const;
    const siblings = filesByDirectory.get(directory);
    if (siblings) {
      siblings.push(row);
    } else {
      filesByDirectory.set(directory, [row]);
    }
  }

  // File IDs stay distinct even when two changes have the same path, or a file becomes a directory.
  const directories = buildFileTree(
    [...filesByDirectory.keys()].map((path) => ({ path, kind: "directory" })),
  );
  const rows: ReviewFileNavigatorRow[] = [];
  function appendChildren(nodes: ReadonlyArray<FileTreeNode>, path: string, depth: number) {
    for (const node of nodes) {
      const expanded = !collapsedDirectories.has(node.path);
      rows.push({ kind: "directory", path: node.path, name: node.name, depth, expanded });
      if (expanded) appendChildren(node.children, node.path, depth + 1);
    }
    for (const file of filesByDirectory.get(path) ?? []) {
      rows.push({ ...file, depth });
    }
  }
  appendChildren(directories, "", 0);
  return rows;
}
