import type { MarkdownChunk } from "@t3tools/shared/markdownChunks";
import type { NativeViewportSample } from "../diffs/nativeReviewDiffSurface";
import type { FileReadingPosition } from "./file-viewer-state";

export type FileScrollCapture = () => void | Promise<void>;

export function afterFileScrollCapture(capture: FileScrollCapture | null, next: () => void) {
  const pending = capture?.();
  if (pending) void pending.then(next, next);
  else next();
}

export function createViewportSampleReader() {
  let latestSequence = 0;
  return (sample: NativeViewportSample | null, write?: (position: FileReadingPosition) => void) => {
    if (!sample || !(sample.sequence > latestSequence)) return;
    latestSequence = sample.sequence;
    write?.({ line: sample.rowIndex + 1, offset: sample.offset });
  };
}

export function visibleLegendAnchor(
  anchor: { index: number; offset: number },
  topInset: number,
  rowCount: number,
  sizeAtIndex: (index: number) => number | undefined,
  separatorSize = 0,
) {
  let { index } = anchor;
  // A signed offset on the first row preserves padding at the start of the list.
  let offset = anchor.offset + topInset;
  while (true) {
    const size = sizeAtIndex(index);
    const isLastRow = index + 1 === rowCount;
    if (size === undefined || offset < size - (isLastRow ? 0 : separatorSize)) break;
    if (isLastRow) {
      offset = Math.max(0, size - 1);
      break;
    }
    offset -= size;
    index++;
  }
  return { index, offset };
}

export function sourceScrollIndex(position: FileReadingPosition, lineCount: number) {
  const index = Math.max(0, Math.min(position.line - 1, lineCount - 1));
  return { index, viewOffset: index === position.line - 1 ? -position.offset : 0 };
}

export interface LocatedMarkdownChunk extends MarkdownChunk {
  readonly line: number;
}

export function locateMarkdownChunks(chunks: readonly MarkdownChunk[]): LocatedMarkdownChunk[] {
  let next = 1;
  return chunks.map((chunk) => {
    const line = next;
    next += chunk.lines;
    return { ...chunk, line };
  });
}

export function markdownScrollIndex(
  position: FileReadingPosition,
  chunks: ReadonlyArray<{ readonly line: number }>,
) {
  const index = Math.max(
    0,
    chunks.findLastIndex(({ line }) => line <= position.line),
  );
  const offset =
    position.renderer !== "source" && position.line === chunks[index]?.line ? position.offset : 0;
  return { index, viewOffset: offset === 0 ? 0 : -offset };
}

export interface FileOpening {
  readonly path: string | null;
  readonly line: number | null;
  readonly lineRequest?: string | undefined;
  readonly revealLine: number | null;
  readonly visit: number;
  readonly forceSource: boolean;
  readonly request: number;
}

export function advanceFileOpening(
  current: FileOpening,
  path: string | null,
  line: number | null,
  lineRequest: string | undefined,
  visit: number,
): FileOpening {
  const samePath = path === current.path;
  const sameVisit = visit === current.visit;
  if (samePath && sameVisit && line === current.line && lineRequest === current.lineRequest)
    return current;
  return {
    path,
    line,
    lineRequest,
    revealLine: line ?? (samePath && sameVisit ? current.revealLine : null),
    visit,
    forceSource: line !== null || (samePath && current.forceSource),
    request: line === null ? current.request : current.request + 1,
  };
}

export function containsSourceLine(contents: string, line: number) {
  for (let i = 0; i < contents.length && line > 1; i++) {
    if (contents[i] === "\n" || (contents[i] === "\r" && contents[i + 1] !== "\n")) line--;
  }
  return line <= 1;
}
