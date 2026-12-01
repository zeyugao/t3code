import { splitMarkdown } from "@t3tools/shared/markdownChunks";
import { expect, it } from "vite-plus/test";

import {
  advanceFileOpening,
  afterFileScrollCapture,
  containsSourceLine,
  createViewportSampleReader,
  locateMarkdownChunks,
  markdownScrollIndex,
  sourceScrollIndex,
  visibleLegendAnchor,
} from "./file-reading-position";

it("saves the moving viewport before navigation and discards delayed settlement events", async () => {
  const samples = createViewportSampleReader();
  const snapshot = Promise.withResolvers<{ rowIndex: number; offset: number; sequence: number }>();
  const switched = Promise.withResolvers<void>();
  const saved: { line: number; offset: number }[] = [];
  const write = (position: (typeof saved)[number]) => saved.push(position);
  samples({ rowIndex: 10, offset: 4, sequence: 1 }, write);
  const restoreOnReturn: typeof saved = [];
  afterFileScrollCapture(
    () => snapshot.promise.then((sample) => samples(sample, write)),
    () => {
      restoreOnReturn.push(...saved.slice(-1));
      switched.resolve();
    },
  );
  expect(restoreOnReturn).toHaveLength(0);
  snapshot.resolve({ rowIndex: 350, offset: 3, sequence: 3 });
  await switched.promise;
  expect(restoreOnReturn).toEqual([{ line: 351, offset: 3 }]);
  samples({ rowIndex: 34, offset: 2, sequence: 2 }, write);
  expect(saved).toEqual([
    { line: 11, offset: 4 },
    { line: 351, offset: 3 },
  ]);

  let immediate = false;
  afterFileScrollCapture(null, () => {
    immediate = true;
  });
  expect(immediate).toBe(true);
});

it("restores the intra-row offset and clamps after a file shrinks", () => {
  expect(sourceScrollIndex({ line: 300, offset: 7 }, 500)).toEqual({ index: 299, viewOffset: -7 });
  expect(sourceScrollIndex({ line: 300, offset: 7 }, 80)).toEqual({ index: 79, viewOffset: 0 });
  expect(containsSourceLine("a\r\nb\rc\n", 4)).toBe(true);
  expect(containsSourceLine("a\r\nb\rc\n", 5)).toBe(false);
});

it("moves a LegendList anchor below the inset using measured row sizes and gaps", () => {
  const sizes = [26, 60, 19];
  const visible = (offset: number, inset: number) =>
    visibleLegendAnchor({ index: 0, offset }, inset, sizes.length, (index) => sizes[index]);
  expect(visible(8, 48)).toEqual({ index: 1, offset: 30 });
  expect(visible(8, 18)).toEqual({ index: 1, offset: 0 });
  expect(visible(8, 82)).toEqual({ index: 2, offset: 4 });
  expect(visible(8, 150)).toEqual({ index: 2, offset: 18 });
  expect(visible(-10, 8)).toEqual({ index: 0, offset: -2 });

  // Legend measures each Markdown chunk and its separator as a single row.
  const rowStarts = [0, 26, 86];
  const chunks = [{ line: 1 }, { line: 2 }, { line: 3 }];
  for (const inset of [0, 18, 48, 82]) {
    const saved = visible(8, inset);
    const target = markdownScrollIndex({ line: saved.index + 1, offset: saved.offset }, chunks);
    expect(rowStarts[target.index]! - target.viewOffset - inset).toBe(8);
  }
  const atStart = visible(-10, 8);
  expect(
    sourceScrollIndex({ line: atStart.index + 1, offset: atStart.offset }, sizes.length),
  ).toEqual({ index: 0, viewOffset: 2 });
});

it("preserves the reveal for a renderer that mounts after the route clears its line", () => {
  const initial = {
    path: "notes.md",
    line: null,
    revealLine: null,
    visit: 0,
    forceSource: false,
    request: 0,
  };
  const reveal = advanceFileOpening(initial, "notes.md", 42, undefined, 0);
  const consumed = advanceFileOpening(reveal, "notes.md", null, undefined, 0);
  expect(reveal.request).toBe(1);
  expect(consumed).toMatchObject({ line: null, revealLine: 42, forceSource: true, request: 1 });
  expect(advanceFileOpening(consumed, "notes.md", null, undefined, 0)).toBe(consumed);
  expect(advanceFileOpening(consumed, "notes.md", 42, undefined, 0).request).toBe(2);
  const firstTap = advanceFileOpening(initial, "notes.md", 42, "tap-1", 0);
  const secondTap = advanceFileOpening(firstTap, "notes.md", 42, "tap-2", 0);
  expect(secondTap).toMatchObject({ line: 42, request: 2 });
  expect(advanceFileOpening(secondTap, "notes.md", 42, "tap-2", 0)).toBe(secondTap);
  expect(advanceFileOpening(consumed, "notes.md", null, undefined, 1).revealLine).toBeNull();
  expect(advanceFileOpening(consumed, "bar.md", null, undefined, 0)).toMatchObject({
    revealLine: null,
    forceSource: false,
  });
});

it("resolves a Markdown position to the containing chunk and keeps offsets only in that chunk", () => {
  const { chunks } = splitMarkdown(
    "# One\n\nFirst paragraph.\n\n# Two\n\nSecond paragraph.\n\n# Three\n\nThird paragraph.",
    5,
  );
  const located = locateMarkdownChunks(chunks);
  expect(located.map(({ line }) => line)).toEqual([1, 3, 5, 7, 9, 11]);
  expect(markdownScrollIndex({ line: 7, offset: 11 }, located)).toEqual({
    index: 3,
    viewOffset: -11,
  });
  expect(markdownScrollIndex({ line: 8, offset: 11 }, located)).toEqual({
    index: 3,
    viewOffset: 0,
  });
});
