import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

const openDatabaseAsync = vi.hoisted(() => vi.fn());

vi.mock("expo-sqlite", () => ({ openDatabaseAsync }));

import {
  createFileViewerStore,
  fileTabScope,
  fileViewerEntryKey,
  openFile,
  treeScope,
  type StoredFileViewerEntry,
} from "../features/files/file-viewer-state";
import * as MobileDatabase from "./mobile-database";

describe("mobile database", () => {
  const environmentId =
    "cached-environment" as import("@t3tools/contracts/baseSchemas").EnvironmentId;
  const otherEnvironment =
    "other-environment" as import("@t3tools/contracts/baseSchemas").EnvironmentId;

  async function sqliteDatabase() {
    const { DatabaseSync } = await import("node:sqlite");
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec("PRAGMA user_version = 1");
    const database = {
      execAsync: async (sql: string) => {
        sqlite.exec(sql);
      },
      runAsync: async (sql: string, ...args: Array<string | number>) =>
        sqlite.prepare(sql).run(...args),
      getFirstAsync: async (sql: string, ...args: Array<string | number>) =>
        sqlite.prepare(sql).get(...args),
      getAllAsync: async (sql: string, ...args: Array<string | number>) =>
        sqlite.prepare(sql).all(...args),
      withExclusiveTransactionAsync: async (run: (transaction: unknown) => Promise<void>) => {
        await run(database);
      },
      closeAsync: async () => {
        sqlite.close();
      },
    };
    openDatabaseAsync.mockResolvedValueOnce(database);
    return sqlite;
  }

  it.effect("restores cached pull requests and clears them with the environment", () =>
    Effect.gen(function* () {
      yield* Effect.promise(sqliteDatabase);
      const database = yield* MobileDatabase.make;
      yield* database.saveCache(environmentId, "pull-request", "v1:list", 1, '{"entries":[]}');
      yield* database.saveCache(otherEnvironment, "pull-request", "v1:list", 1, "other");
      expect(yield* database.loadCache(environmentId, "pull-request", "v1:list")).toEqual(
        Option.some('{"entries":[]}'),
      );
      yield* database.clearEnvironmentCache(environmentId);
      expect((yield* database.loadCache(environmentId, "pull-request", "v1:list"))._tag).toBe(
        "None",
      );
      expect((yield* database.loadCache(otherEnvironment, "pull-request", "v1:list"))._tag).toBe(
        "Some",
      );
    }),
  );

  it.effect(
    "trims pull-request caches by expiry, count, and UTF-8 bytes without touching other scopes",
    () =>
      Effect.gen(function* () {
        const sqlite = yield* Effect.promise(sqliteDatabase);
        const database = yield* MobileDatabase.make;
        const now = 1_700_000_000_000;
        using _now = vi.spyOn(Date, "now").mockReturnValue(now);

        const insert = sqlite.prepare(
          `INSERT INTO client_cache (environment_id, kind, cache_key, schema_version, payload, updated_at)
         VALUES (?, ?, ?, 1, ?, ?)`,
        );
        // 30-day expired entry and other environment / kind entries that must be untouched.
        insert.run(
          environmentId,
          "pull-request",
          "expired",
          "old",
          now - 30 * 24 * 60 * 60_000 - 1,
        );
        insert.run(
          otherEnvironment,
          "pull-request",
          "other-env",
          "x".repeat(1024),
          now - 40 * 24 * 60 * 60_000,
        );
        insert.run(environmentId, "other-kind", "other-kind", "keep", now - 40 * 24 * 60 * 60_000);

        // Fill 8 entries of 4 MiB each using 4-byte UTF-8 emojis (1,048,576 code points = 4 MiB)
        // plus tied timestamps to exercise deterministic `ORDER BY updated_at DESC, cache_key` eviction.
        const fourMibUtf8 = "😀".repeat(1024 * 1024);
        for (let index = 0; index < 8; index += 1) {
          insert.run(environmentId, "pull-request", `patch-${index}`, fourMibUtf8, now - 1_000);
        }

        // Adding a newest entry pushes total over 32 MiB, evicting the expired entry and `patch-7` (highest key on tie).
        yield* database.saveCache(environmentId, "pull-request", "newest", 1, "ok");

        const remaining = (
          sqlite
            .prepare(
              "SELECT cache_key FROM client_cache WHERE environment_id = ? AND kind = 'pull-request' ORDER BY cache_key",
            )
            .all(environmentId) as Array<{ readonly cache_key: string }>
        ).map((row) => row.cache_key);

        expect(remaining).toEqual([
          "newest",
          "patch-0",
          "patch-1",
          "patch-2",
          "patch-3",
          "patch-4",
          "patch-5",
          "patch-6",
        ]);

        // Verify other environment and other kind rows survived intact.
        const untouched = sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM client_cache WHERE environment_id = ? OR kind = ?",
          )
          .get(otherEnvironment, "other-kind") as { readonly count: number };
        expect(untouched.count).toBe(2);

        // Verify 256-row cap with small entries.
        sqlite.exec(
          `DELETE FROM client_cache WHERE environment_id = '${environmentId}' AND kind = 'pull-request'`,
        );
        for (let index = 0; index < 257; index += 1) {
          insert.run(
            environmentId,
            "pull-request",
            `row-${String(index).padStart(3, "0")}`,
            "x",
            now - 1_000,
          );
        }
        yield* database.saveCache(environmentId, "pull-request", "row-top", 1, "x");
        const countRow = sqlite
          .prepare(
            "SELECT COUNT(*) AS count FROM client_cache WHERE environment_id = ? AND kind = 'pull-request'",
          )
          .get(environmentId) as { readonly count: number };
        expect(countRow.count).toBe(256);
      }),
  );

  it.effect("skips schema migration on reopen once user_version is current", () =>
    Effect.gen(function* () {
      const { DatabaseSync } = yield* Effect.promise(() => import("node:sqlite"));
      const sqlite = new DatabaseSync(":memory:");
      sqlite.exec("PRAGMA user_version = 1");
      const withExclusiveTransactionAsync = vi.fn(
        async (run: (transaction: unknown) => Promise<void>) => {
          await run(database);
        },
      );
      const database = {
        execAsync: async (sql: string) => {
          sqlite.exec(sql);
        },
        runAsync: async (sql: string, ...args: Array<string | number>) =>
          sqlite.prepare(sql).run(...args),
        getFirstAsync: async (sql: string, ...args: Array<string | number>) =>
          sqlite.prepare(sql).get(...args),
        getAllAsync: async (sql: string, ...args: Array<string | number>) =>
          sqlite.prepare(sql).all(...args),
        withExclusiveTransactionAsync,
        closeAsync: async () => undefined,
      };
      openDatabaseAsync.mockResolvedValueOnce(database).mockResolvedValueOnce(database);

      const first = yield* MobileDatabase.make;
      yield* first.saveCache(environmentId, "shell", "snapshot", 1, '{"ok":true}');
      expect(withExclusiveTransactionAsync).toHaveBeenCalledTimes(1);

      const reopened = yield* MobileDatabase.make;
      expect(withExclusiveTransactionAsync).toHaveBeenCalledTimes(1);
      expect(yield* reopened.loadCache(environmentId, "shell", "snapshot")).toEqual(
        Option.some('{"ok":true}'),
      );
      sqlite.close();
    }),
  );

  it.effect(
    "rehydrates tabs and tree intent without persisting searches or losing state on cache clear",
    () =>
      Effect.gen(function* () {
        yield* Effect.promise(sqliteDatabase);
        const database = yield* MobileDatabase.make;
        const env = EnvironmentId.make("reader");
        const workspace = treeScope(env, "/repo");
        const scope = fileTabScope(env, "/repo", ThreadId.make("thread"));
        const remoteScope = fileTabScope(otherEnvironment, "/repo", ThreadId.make("thread"));
        const queued: Array<{ entry: StoredFileViewerEntry; remove: boolean }> = [];
        let stored = yield* database.loadFileViewerEntries;
        const persistence = {
          load: async () => stored,
          write: async (entry: StoredFileViewerEntry, remove: boolean) => {
            queued.push({ entry, remove });
          },
          clear: async () => {},
        };
        const store = createFileViewerStore(persistence);
        yield* Effect.promise(store.hydrate);
        store.updateTabs(scope, (files) => ["spec.md", "src/index.ts"].reduce(openFile, files));
        store.updateTab(scope, "spec.md", (tab) => ({
          ...tab,
          mode: "preview",
          position: { line: 22, offset: 12 },
        }));
        store.updateTab(scope, "src/index.ts", (tab) => ({
          ...tab,
          position: { line: 300, offset: 7 },
        }));
        store.updateTabs(remoteScope, (files) => openFile(files, "remote.ts"));
        store.updateTree(workspace, (tree) => ({
          ...tree,
          expandedPaths: new Set(["src"]),
          searchQuery: "index",
          anchor: { path: "src/index.ts", offset: 3 },
        }));
        yield* Effect.promise(store.flush);
        for (const { entry, remove } of queued) {
          yield* database.saveFileViewerEntry(
            entry.environmentId,
            fileViewerEntryKey(entry),
            remove ? null : JSON.stringify(entry),
          );
        }
        yield* database.clearAllCaches;
        stored = yield* database.loadFileViewerEntries;

        const restarted = createFileViewerStore(persistence);
        yield* Effect.promise(restarted.hydrate);
        expect(restarted.tabs(scope)).toMatchObject({
          activePath: "src/index.ts",
          tabs: [
            { path: "spec.md", mode: "preview", position: { line: 22, offset: 12 } },
            { path: "src/index.ts", position: { line: 300, offset: 7 } },
          ],
        });
        expect(restarted.tree(workspace)).toMatchObject({
          expandedPaths: new Set(["src"]),
          searchQuery: "",
          anchor: { path: "src/index.ts", offset: 3 },
        });
        yield* database.clearFileViewerEnvironment(env);
        stored = yield* database.loadFileViewerEntries;
        const afterRemoval = createFileViewerStore(persistence);
        yield* Effect.promise(afterRemoval.hydrate);
        expect(afterRemoval.tabs(scope).tabs).toEqual([]);
        expect(afterRemoval.tree(workspace).expandedPaths.size).toBe(0);
        expect(afterRemoval.tabs(remoteScope).activePath).toBe("remote.ts");
      }),
  );
});
