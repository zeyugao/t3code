import type { SQLiteDatabase } from "expo-sqlite";
import { expect, it } from "vite-plus/test";

import { createFileEditDraftPersistence } from "./file-edit-draft-persistence";

it("updates a file's local draft and clears only the selected environment", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  using sqlite = new DatabaseSync(":memory:");
  const database = Object.assign({
    execAsync: async (sql: string) => sqlite.exec(sql),
    runAsync: async (sql: string, ...args: Array<string | number>) =>
      sqlite.prepare(sql).run(...args),
    getAllAsync: async (sql: string) => sqlite.prepare(sql).all(),
    closeAsync: async () => sqlite.close(),
  }) as unknown as SQLiteDatabase;
  const storage = createFileEditDraftPersistence(async () => database);
  expect(await storage.load()).toEqual([]);
  await storage.write("host", "file", "old draft");
  await storage.write("host", "file", "new draft");
  await storage.write("other-host", "file", "other draft");
  expect((await storage.load()).toSorted()).toEqual(["new draft", "other draft"]);
  await storage.clear("host");
  expect(await storage.load()).toEqual(["other draft"]);
  await storage.write("other-host", "file", null);
  expect(await storage.load()).toEqual([]);
});
