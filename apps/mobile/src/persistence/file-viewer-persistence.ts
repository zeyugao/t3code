import * as Effect from "effect/Effect";

import {
  fileViewerEntryKey,
  type StoredFileViewerEntry,
} from "../features/files/file-viewer-state";
import { MobileDatabase } from "./mobile-database";

async function runDatabase<A, E>(
  use: (database: MobileDatabase["Service"]) => Effect.Effect<A, E>,
) {
  const { runtime } = await import("../lib/runtime");
  return runtime.runPromise(MobileDatabase.pipe(Effect.flatMap(use)));
}

export const fileViewerPersistence = {
  load: () => runDatabase((database) => database.loadFileViewerEntries),
  write: (entry: StoredFileViewerEntry, remove: boolean) =>
    runDatabase((database) =>
      database.saveFileViewerEntry(
        entry.environmentId,
        fileViewerEntryKey(entry),
        remove ? null : JSON.stringify(entry),
      ),
    ),
  clear: (environmentId: string) =>
    runDatabase((database) => database.clearFileViewerEnvironment(environmentId)),
};
