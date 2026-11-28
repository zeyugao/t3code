import type { SQLiteDatabase } from "expo-sqlite";

export function createFileEditDraftPersistence(open: () => Promise<SQLiteDatabase>) {
  let opening: Promise<SQLiteDatabase> | undefined;
  const database = () =>
    (opening ??= (async () => {
      const client = await open();
      try {
        await client.execAsync(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE IF NOT EXISTS file_edit_drafts (
          environment_id TEXT NOT NULL,
          entry_key TEXT NOT NULL,
          payload TEXT NOT NULL,
          PRIMARY KEY (environment_id, entry_key)
        ) WITHOUT ROWID;
      `);
        return client;
      } catch (cause) {
        await client.closeAsync();
        throw cause;
      }
    })().catch((cause: unknown) => {
      opening = undefined;
      throw cause;
    }));
  return {
    async load() {
      const client = await database();
      const rows = await client.getAllAsync<{ payload: string }>(
        "SELECT payload FROM file_edit_drafts",
      );
      return rows.map(({ payload }) => payload);
    },
    async write(environmentId: string, key: string, payload: string | null) {
      const client = await database();
      if (payload === null) {
        await client.runAsync(
          "DELETE FROM file_edit_drafts WHERE environment_id = ? AND entry_key = ?",
          environmentId,
          key,
        );
      } else {
        await client.runAsync(
          `INSERT INTO file_edit_drafts (environment_id, entry_key, payload) VALUES (?, ?, ?)
           ON CONFLICT (environment_id, entry_key) DO UPDATE SET payload = excluded.payload`,
          environmentId,
          key,
          payload,
        );
      }
    },
    async clear(environmentId: string) {
      const client = await database();
      await client.runAsync("DELETE FROM file_edit_drafts WHERE environment_id = ?", environmentId);
    },
  };
}

export const fileEditDraftPersistence = createFileEditDraftPersistence(async () => {
  const [{ openDatabaseAsync }, { requireNativeModule }, { whenProtectedDataAvailable }] =
    await Promise.all([import("expo-sqlite"), import("expo"), import("../lib/protectedData")]);
  await whenProtectedDataAvailable();
  const storage = requireNativeModule<{ prepareFileDraftDirectory: () => Promise<string> }>(
    "T3NativeControls",
  );
  const directory = await storage.prepareFileDraftDirectory();
  return openDatabaseAsync("drafts.sqlite", { useNewConnection: true }, directory);
});
