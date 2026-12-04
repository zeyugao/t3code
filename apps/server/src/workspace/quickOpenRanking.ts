import type { ProjectEntry } from "@t3tools/contracts/project";
import { prepareFilePathSearch } from "@t3tools/shared/searchRanking";

export function rankQuickOpenFiles(entries: ReadonlyArray<ProjectEntry>, query: string) {
  const scorePath = prepareFilePathSearch(query);
  return entries
    .map((entry) => ({ entry, ...scorePath(entry.path) }))
    .sort(
      (left, right) =>
        left.score - right.score ||
        left.nameLength - right.nameLength ||
        left.entry.path.length - right.entry.path.length,
    )
    .map(({ entry }) => entry);
}
