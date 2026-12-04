import { graphemeSegments } from "unicode-segmenter/grapheme";
import { continuesCluster } from "./graphemes.ts";

export type RankedSearchResult<T> = {
  item: T;
  score: number;
  tieBreaker: string;
};

// A dot is only a prefix as "./" or "../"; ".github" and ".env" name dotfiles.
export const PATH_QUERY_PREFIX_PATTERN = /^(?:[@/]|\.{1,2}(?=\/|$))+/;

const NON_ASCII = /[^\x00-\x7f]/;

/** Accents dropped, lower case, spaces collapsed: for matching names as typed. */
export function normalizeSearchText(value: string): string {
  // ASCII is unchanged by NFKD, mark removal, and the final-sigma fold.
  if (!NON_ASCII.test(value)) {
    return value.toLowerCase().replace(/\s+/g, " ").trim();
  }
  return (
    value
      .normalize("NFKD")
      // Fold accents, presentation selectors and optional Arabic marks, not vowel signs that distinguish words.
      .replace(/(?=\p{M})[\p{Diacritic}\p{Variation_Selector}\p{scx=Arabic}]/gu, "")
      .toLowerCase()
      .replace(/ς/g, "σ")
      .replace(/\s+/g, " ")
      .trim()
  );
}

export function normalizeSearchQuery(
  input: string,
  options?: {
    trimLeadingPattern?: RegExp;
  },
): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return "";
  }
  return options?.trimLeadingPattern
    ? trimmed.replace(options.trimLeadingPattern, "").toLowerCase()
    : trimmed.toLowerCase();
}

function isSurrogatePairAt(value: string, index: number, unit: number): boolean {
  return unit >= 0xd800 && unit <= 0xdbff && (value.charCodeAt(index + 1) & 0xfc00) === 0xdc00;
}

function findLoneSurrogateIndex(value: string, start: number, target: number): number {
  for (let index = start; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (isSurrogatePairAt(value, index, unit)) index += 1;
    else if (unit === target) return index;
  }
  return -1;
}

export function scoreSubsequenceMatch(
  value: string,
  query: string,
  options?: { ignorePosition?: boolean },
): number | null {
  if (!query) return 0;

  let queryIndex = 0;
  let searchFrom = 0;
  let firstMatchIndex = -1;
  let previousMatchIndex = -1;
  let gapPenalty = 0;

  // indexOf could land on half of a surrogate pair, so a lone surrogate keeps the full scan.
  while (queryIndex < query.length) {
    if (value.length - searchFrom < query.length - queryIndex) return null;
    const unit = query.charCodeAt(queryIndex);
    const isPair = isSurrogatePairAt(query, queryIndex, unit);
    const valueStep = isPair ? 2 : 1;
    const valueIndex =
      !isPair && unit >= 0xd800 && unit <= 0xdfff
        ? findLoneSurrogateIndex(value, searchFrom, unit)
        : value.indexOf(
            isPair ? query.slice(queryIndex, queryIndex + 2) : query[queryIndex]!,
            searchFrom,
          );
    if (valueIndex === -1) return null;

    if (firstMatchIndex === -1) {
      firstMatchIndex = valueIndex;
    }
    if (previousMatchIndex !== -1) {
      gapPenalty += valueIndex - previousMatchIndex - 1;
    }

    previousMatchIndex = valueIndex + valueStep - 1;
    searchFrom = previousMatchIndex + 1;
    queryIndex += valueStep;
    if (queryIndex === query.length) {
      const spanPenalty = previousMatchIndex - firstMatchIndex + 1 - query.length;
      if (options?.ignorePosition) {
        return gapPenalty * 3 + spanPenalty;
      }
      const lengthPenalty = Math.min(64, value.length - query.length);
      return firstMatchIndex * 2 + gapPenalty * 3 + spanPenalty + lengthPenalty;
    }
  }

  return null;
}

function lengthPenalty(value: string, query: string): number {
  return Math.min(64, Math.max(0, value.length - query.length));
}

const DEFAULT_BOUNDARY_MARKERS = [" ", "-", "_", "/"] as const;

function findBoundaryMatchIndex(
  value: string,
  query: string,
  boundaryMarkers: readonly string[],
  firstMatchIndex: number,
): number | null {
  if (boundaryMarkers.length === 0) return null;

  for (
    let matchIndex = firstMatchIndex;
    matchIndex !== -1;
    matchIndex = value.indexOf(query, matchIndex + 1)
  ) {
    for (const marker of boundaryMarkers) {
      const start = matchIndex - marker.length;
      if (start >= 0 && value.startsWith(marker, start)) return matchIndex;
    }
  }

  return null;
}

/** value and query must already be trimmed and lowercased. */
export function scoreQueryMatch(input: {
  value: string;
  query: string;
  exactBase: number;
  prefixBase?: number;
  boundaryBase?: number;
  includesBase?: number;
  fuzzyBase?: number;
  boundaryMarkers?: readonly string[];
  ignorePosition?: boolean;
}): number | null {
  const { value, query } = input;
  const ignorePosition = input.ignorePosition === true;
  const penalty = ignorePosition ? 0 : lengthPenalty(value, query);

  if (!value || !query) {
    return null;
  }

  if (value === query) {
    return input.exactBase;
  }

  if (input.prefixBase !== undefined && value.startsWith(query)) {
    return input.prefixBase + penalty;
  }

  const includesIndex =
    input.boundaryBase !== undefined || input.includesBase !== undefined
      ? value.indexOf(query)
      : -1;
  if (input.boundaryBase !== undefined && includesIndex !== -1) {
    const boundaryIndex = findBoundaryMatchIndex(
      value,
      query,
      input.boundaryMarkers ?? DEFAULT_BOUNDARY_MARKERS,
      includesIndex,
    );
    if (boundaryIndex !== null) {
      return input.boundaryBase + (ignorePosition ? 0 : boundaryIndex * 2) + penalty;
    }
  }

  if (input.includesBase !== undefined && includesIndex !== -1) {
    return input.includesBase + (ignorePosition ? 0 : includesIndex * 2) + penalty;
  }

  if (input.fuzzyBase !== undefined) {
    const fuzzyScore = scoreSubsequenceMatch(value, query, { ignorePosition });
    if (fuzzyScore !== null) {
      return input.fuzzyBase + fuzzyScore;
    }
  }

  return null;
}

function compareRankedSearchResults<T>(
  left: RankedSearchResult<T>,
  right: RankedSearchResult<T>,
): number {
  const scoreDelta = left.score - right.score;
  if (scoreDelta !== 0) return scoreDelta;
  if (left.tieBreaker === right.tieBreaker) return 0;
  return left.tieBreaker.localeCompare(right.tieBreaker);
}

function findInsertionIndex<T>(
  rankedEntries: RankedSearchResult<T>[],
  candidate: RankedSearchResult<T>,
  highBound = rankedEntries.length,
): number {
  let low = 0;
  let high = highBound;

  while (low < high) {
    const middle = (low + high) >>> 1;
    const current = rankedEntries[middle];
    if (!current) {
      break;
    }

    if (compareRankedSearchResults(candidate, current) < 0) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }

  return low;
}

export function insertRankedSearchResult<T>(
  rankedEntries: RankedSearchResult<T>[],
  candidate: RankedSearchResult<T>,
  limit: number,
): void {
  if (limit <= 0) {
    return;
  }

  const length = rankedEntries.length;
  // A full list rejects most candidates with one comparison against its last entry.
  const last = rankedEntries[limit - 1];
  if (last !== undefined) {
    if (compareRankedSearchResults(candidate, last) >= 0) {
      return;
    }
    const insertionIndex = findInsertionIndex(rankedEntries, candidate, limit - 1);
    for (let index = length - 1; index > insertionIndex; index -= 1) {
      rankedEntries[index] = rankedEntries[index - 1]!;
    }
    rankedEntries[insertionIndex] = candidate;
    return;
  }

  if (length === 0 || compareRankedSearchResults(candidate, rankedEntries[length - 1]!) >= 0) {
    rankedEntries.push(candidate);
    return;
  }

  const insertionIndex = findInsertionIndex(rankedEntries, candidate, length - 1);
  rankedEntries.push(rankedEntries[length - 1]!);
  for (let index = length - 1; index > insertionIndex; index -= 1) {
    rankedEntries[index] = rankedEntries[index - 1]!;
  }
  rankedEntries[insertionIndex] = candidate;
}

export function fileSearchQueryCharacters(query: string): readonly string[] {
  return composedCharacters(
    normalizeSearchQuery(query, { trimLeadingPattern: PATH_QUERY_PREFIX_PATTERN }).replaceAll(
      /\s/g,
      "",
    ),
  )
    .map(foldCharacter)
    .filter((char) => char.length > 0);
}

// Accents only: Indic and Thai vowel signs are letters and still have to match.
const COMBINING_ACCENTS = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\ufe20-\ufe2f]/g;

function foldCharacter(char: string) {
  if (char.length === 1 && char <= "\x7f") return char;
  return char.normalize("NFD").replace(COMBINING_ACCENTS, "").replace("ς", "σ");
}

// A letter and the marks or jamo that compose onto it (NFD が, 한) are one character.
// Nothing below U+0300 composes onto the character before it.
function composedCharacters(text: string): string[] {
  const chars: string[] = [];
  for (const char of text) {
    const previous = chars.at(-1);
    if (
      previous !== undefined &&
      char >= "\u0300" &&
      (previous + char).normalize("NFC") !== previous.normalize("NFC") + char.normalize("NFC")
    ) {
      chars[chars.length - 1] = previous + char;
    } else {
      chars.push(char);
    }
  }
  return chars;
}

// A highlight must not split a glyph. Hermes lacks Intl.Segmenter.
function wholeGraphemes(value: string, indices: ReadonlyArray<number>): number[] {
  const whole: number[] = [];
  let next = 0;
  let start = 0;
  for (const { index, segment } of graphemeSegments(value)) {
    if (next === indices.length) break;
    const end = index + segment.length;
    if (end < value.length && continuesCluster(value, end)) continue;
    if (indices[next]! < end) {
      for (let i = start; i < end; i += 1) whole.push(i);
      while (next < indices.length && indices[next]! < end) next += 1;
    }
    start = end;
  }
  return whole;
}

/** Return null for unmatched subsequences; server-matched entries still render without highlights. */
export function findMatchIndices(
  value: string,
  queryChars: ReadonlyArray<string>,
): number[] | null {
  if (queryChars.length === 0) return [];

  // Whole-string lowercasing preserves context-sensitive rules like Greek final sigma (Σ → ς).
  const normalizedValue = value.toLowerCase();
  const indices: number[] = [];
  let offset = 0;
  if (!NON_ASCII.test(value)) {
    // Each folded query character must match exactly one ASCII character.
    for (const char of queryChars) {
      if (char.length !== 1) return null;
      const index = normalizedValue.indexOf(char, offset);
      if (index === -1) return null;
      indices.push(index);
      offset = index + 1;
    }
    return indices;
  }

  // Lowercasing lengthens İ (to i̇) and shortens nothing, so only a length change needs mapping back.
  const sourceSpans: Array<readonly [number, number]> = [];
  if (normalizedValue.length !== value.length) {
    let sourceOffset = 0;
    for (const char of value) {
      const span = [sourceOffset, sourceOffset + char.length] as const;
      for (let n = char.toLowerCase().length; n > 0; n -= 1) sourceSpans.push(span);
      sourceOffset = span[1];
    }
  }

  let queryIndex = 0;
  let highlighting = false;

  for (const char of composedCharacters(normalizedValue)) {
    const folded = foldCharacter(char);
    const start = sourceSpans[offset]?.[0] ?? offset;
    const end = sourceSpans[offset + char.length - 1]?.[1] ?? offset + char.length;
    offset += char.length;

    // An accent has no match of its own; it joins the highlight of the letter before it.
    if (folded.length > 0 && queryIndex === queryChars.length) break;
    if (folded.length === 0 ? highlighting : folded === queryChars[queryIndex]) {
      for (let i = Math.max(start, (indices.at(-1) ?? -1) + 1); i < end; i += 1) indices.push(i);
      if (folded.length > 0) queryIndex += 1;
      highlighting = true;
    } else if (folded.length > 0) {
      highlighting = false;
    }
  }

  return queryIndex === queryChars.length ? wholeGraphemes(value, indices) : null;
}

export function groupMatchRanges(
  indices: ReadonlyArray<number>,
): Array<readonly [start: number, end: number]> {
  const ranges: Array<[number, number]> = [];
  for (const index of indices) {
    const previous = ranges.at(-1);
    if (previous && previous[1] === index) {
      previous[1] = index + 1;
    } else {
      ranges.push([index, index + 1]);
    }
  }
  return ranges;
}

const FILE_SEARCH_BOUNDARIES = ["/", ".", "-", "_", " "];
const PATH_MATCH_PENALTY = 100_000;

function fileSearchMatchScore(value: string, query: string) {
  return scoreQueryMatch({
    value,
    query,
    exactBase: 0,
    prefixBase: 100,
    boundaryBase: 500,
    includesBase: 10_000,
    fuzzyBase: 25_000,
    boundaryMarkers: FILE_SEARCH_BOUNDARIES,
  });
}

/** Score filenames first, falling back to their paths. Native candidates may also match index syntax. */
export function prepareFilePathSearch(query: string) {
  const normalized = query.replaceAll("\\", "/").toLowerCase().trim();
  const terms = normalized.split(/\s+/u).filter(Boolean);
  return (relativePath: string) => {
    const path = relativePath.toLowerCase();
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (path === normalized) return { score: -1, matched: true, nameLength: name.length };
    let score = 0;
    let matched = true;
    for (const term of terms) {
      const labelScore = term.includes("/") ? null : fileSearchMatchScore(name, term);
      if (labelScore !== null) {
        score += labelScore;
      } else {
        const pathScore = fileSearchMatchScore(path, term);
        matched &&= pathScore !== null;
        score += PATH_MATCH_PENALTY + (pathScore ?? PATH_MATCH_PENALTY);
      }
    }
    return { score, matched, nameLength: name.length };
  };
}
