import type {
  OrchestrationV2FileChangeDetail,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { quoteGitPatchPath } from "@t3tools/shared/gitPatchPath";
import { FILE_HEADERS_ONLY, formatPatch, structuredPatch } from "diff";
import type * as Path from "effect/Path";
import { piRecordField, piRecordString } from "./rpc.ts";

type FileChangeItem = Extract<OrchestrationV2TurnItem, { type: "file_change" }>;
type Snapshot = string | null | undefined;

interface FileState {
  before: Snapshot;
  after: Snapshot;
  origin: string | undefined;
}

interface AppliedChange {
  readonly change: OrchestrationV2FileChangeDetail;
  readonly before: Snapshot;
  readonly after: Snapshot;
}

// Bound re-diffing of extension data on the provider event loop.
const MAX_DIFF_INPUT = 256 * 1024;
const MAX_DIFF_EDIT_LENGTH = 2048;
const TRUNCATED = "\n… output truncated for transport";

function normalizedPath(
  value: unknown,
  key: string,
  cwd: string,
  paths: Path.Path,
): string | undefined {
  const path = piRecordString(value, key);
  if (!path?.trim() || path.includes("\0")) return undefined;
  const absolute = paths.resolve(cwd, path);
  const relative = paths.relative(cwd, absolute);
  if (!relative) return undefined;
  const displayPath =
    relative === ".." || relative.startsWith(`..${paths.sep}`) || paths.isAbsolute(relative)
      ? absolute
      : relative;
  return paths.sep === "\\" ? displayPath.replaceAll("\\", "/") : displayPath;
}

function appliedChanges(
  entries: ReadonlyArray<unknown>,
  cwd: string,
  paths: Path.Path,
  exact: boolean,
) {
  const files = new Map<string, FileState>();
  const state = (path: string, before: Snapshot) => {
    const existing = files.get(path);
    if (existing) {
      // Pure moves omit content. A later operation can supply the original text.
      if (
        existing.after === undefined &&
        typeof before === "string" &&
        existing.origin !== undefined
      ) {
        const original = files.get(existing.origin);
        if (original && original.before === undefined) original.before = before;
        existing.after = before;
      }
      return existing;
    }
    const file = { before, after: before, origin: before === null ? undefined : path };
    files.set(path, file);
    return file;
  };

  for (const entry of entries) {
    const kind = piRecordString(entry, "kind");
    const path = normalizedPath(entry, kind === "move" ? "sourcePath" : "path", cwd, paths);
    if (path === undefined) continue;
    const absent = exact ? null : undefined;
    if (kind === "add") {
      const content = piRecordString(entry, "content");
      if (content !== undefined)
        state(path, piRecordString(entry, "overwrittenContent") ?? absent).after = content;
      continue;
    }
    if (kind === "delete") {
      const file = state(path, piRecordString(entry, "content"));
      file.after = null;
      file.origin = undefined;
      continue;
    }
    if (kind !== "update" && kind !== "move") continue;
    const before = piRecordString(entry, "oldContent");
    const after = piRecordString(entry, "newContent");
    const destinationPath = normalizedPath(
      entry,
      kind === "move" ? "destinationPath" : "moveTo",
      cwd,
      paths,
    );
    if (kind === "update" && (before === undefined || after === undefined)) continue;
    if (kind === "move" && (destinationPath === undefined || destinationPath === path)) continue;
    const source = state(path, before);
    if (destinationPath === undefined || destinationPath === path) {
      source.after = after;
      continue;
    }
    const destinationBefore =
      kind === "move"
        ? piRecordField(entry, "replacedDestination") === false
          ? null
          : undefined
        : (piRecordString(entry, "overwrittenMoveContent") ?? absent);
    const destination = state(destinationPath, destinationBefore);
    destination.after = kind === "move" ? (source.after ?? undefined) : after;
    destination.origin = source.origin;
    source.after = null;
    source.origin = undefined;
  }

  // A rename can replace an existing destination. Keep both path deltas in that case.
  const movedTo = new Map<string, string>();
  for (const [path, file] of files) {
    if (
      file.before === null &&
      file.after !== null &&
      file.origin !== undefined &&
      files.get(file.origin)?.after === null
    ) {
      movedTo.set(file.origin, path);
    }
  }
  const pairedDestinations = new Set(movedTo.values());
  const changes: AppliedChange[] = [];
  for (const [path, file] of files) {
    const destination = movedTo.get(path);
    if (destination !== undefined) {
      changes.push({
        change: { operation: "update", path: destination, oldPath: path },
        before: file.before,
        after: files.get(destination)!.after,
      });
    } else if (
      !pairedDestinations.has(path) &&
      (file.before !== file.after || (file.before === undefined && file.origin !== path))
    ) {
      const operation = file.before === null ? "add" : file.after === null ? "delete" : "update";
      changes.push({ change: { operation, path }, before: file.before, after: file.after });
    }
  }
  return changes;
}

function renderPatch(changes: ReadonlyArray<AppliedChange>) {
  const sections: string[] = [];
  let additions = 0;
  let deletions = 0;
  let remaining = MAX_DIFF_INPUT;
  let truncated = false;
  let missingContent = false;
  for (const { change, before, after } of changes) {
    const oldFile = quoteGitPatchPath(`a/${change.oldPath ?? change.path}`);
    const newFile = quoteGitPatchPath(`b/${change.path}`);
    let header = `diff --git ${oldFile} ${newFile}\n`;
    if (change.oldPath !== undefined) {
      if (before === after) header += "similarity index 100%\n";
      header += `rename from ${quoteGitPatchPath(change.oldPath)}\nrename to ${quoteGitPatchPath(change.path)}\n`;
      if (before === after) {
        sections.push(header);
        continue;
      }
    }
    if (before === undefined || after === undefined) {
      missingContent = true;
      continue;
    }
    const size = (before?.length ?? 0) + (after?.length ?? 0);
    if (size > remaining) {
      truncated = true;
      continue;
    }
    remaining -= size;
    if (before === null) header += "new file mode 100644\n";
    if (after === null) header += "deleted file mode 100644\n";
    const patch = structuredPatch(
      before === null ? "/dev/null" : oldFile,
      after === null ? "/dev/null" : newFile,
      before ?? "",
      after ?? "",
      undefined,
      undefined,
      { maxEditLength: before === null || after === null ? size : MAX_DIFF_EDIT_LENGTH },
    );
    if (patch === undefined) {
      truncated = true;
      continue;
    }
    for (const hunk of patch.hunks) {
      for (const line of hunk.lines) {
        if (line.startsWith("+")) additions++;
        else if (line.startsWith("-")) deletions++;
      }
    }
    sections.push(header + formatPatch(patch, FILE_HEADERS_ONLY));
  }
  return {
    ...(sections.length > 0 || truncated
      ? { diffStr: sections.join("") + (truncated ? TRUNCATED : "") }
      : {}),
    ...(truncated || missingContent ? {} : { additions, deletions }),
  };
}

export function applyPatchFileChange(
  result: unknown,
  cwd: string,
  paths: Path.Path,
  errorText: string | undefined,
):
  | Pick<
      FileChangeItem,
      "fileName" | "changes" | "diffStr" | "errorMessage" | "additions" | "deletions"
    >
  | undefined {
  const details = piRecordField(result, "details");
  const entries = piRecordField(details, "changes");
  if (!Array.isArray(entries)) return undefined;
  const applied = appliedChanges(entries, cwd, paths, piRecordField(details, "exact") !== false);
  const first = applied[0];
  if (first === undefined) return undefined;
  return {
    fileName: first.change.path,
    changes: applied.map(({ change }) => change),
    ...(errorText === undefined ? renderPatch(applied) : { errorMessage: errorText }),
  };
}
