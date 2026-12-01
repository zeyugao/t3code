import { PROJECT_EDIT_FILE_MAX_BYTES } from "@t3tools/contracts/project";
import type { highlightCode, HighlightScheme } from "../../lib/highlights";
import type { resolveHighlightLanguage } from "../../lib/highlightLanguage";

export function sourceHighlightRanges(
  text: string,
  path: string,
  scheme: HighlightScheme,
  highlight: typeof highlightCode,
  language: typeof resolveHighlightLanguage,
): ReadonlyArray<number> {
  // Keep large drafts editable without allocating a document of native color spans on each refresh.
  if (text.length > PROJECT_EDIT_FILE_MAX_BYTES) return [];
  const ranges = [];
  let offset = 0;
  for (const line of highlight(text, language({ path }), scheme)) {
    for (const token of line) {
      const end = offset + token.content.length;
      if (end > offset && token.color && /^#[\da-f]{6}$/i.test(token.color)) {
        ranges.push(offset, end, Number.parseInt(token.color.slice(1), 16));
      }
      offset = end;
    }
    offset++;
  }
  return ranges;
}
