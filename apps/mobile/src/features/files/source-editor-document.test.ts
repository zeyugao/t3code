import { PROJECT_EDIT_FILE_MAX_BYTES } from "@t3tools/contracts/project";
import { describe, expect, it, vi } from "vite-plus/test";

import { sourceHighlightRanges } from "./source-editor-document";

describe("source editor highlights", () => {
  it("maps tokens to UTF-16 ranges across blank lines and emoji", () => {
    const highlight = vi.fn(() => [
      [
        { content: "😀", color: null, fontStyle: null },
        { content: "let", color: "#aabbcc", fontStyle: null },
      ],
      [],
      [{ content: "x", color: "#ddeeff", fontStyle: 2 }],
      [],
    ]);
    const resolve = vi.fn(() => "typescript");
    expect(sourceHighlightRanges("😀let\n\nx\n", "file.ts", "dark", highlight, resolve)).toEqual([
      2, 5, 0xaabbcc, 7, 8, 0xddeeff,
    ]);
    expect(resolve).toHaveBeenCalledWith({ path: "file.ts" });
    expect(highlight).toHaveBeenCalledWith("😀let\n\nx\n", "typescript", "dark");
  });

  it("skips tokenizing a draft beyond the source editor limit", () => {
    const highlight = vi.fn(() => []);
    const resolve = vi.fn(() => "typescript");
    const text = "a".repeat(PROJECT_EDIT_FILE_MAX_BYTES + 1);
    expect(sourceHighlightRanges(text, "file.ts", "light", highlight, resolve)).toEqual([]);
    expect(highlight).not.toHaveBeenCalled();
  });
});
