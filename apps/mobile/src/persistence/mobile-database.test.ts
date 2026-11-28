import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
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
  const environmentId = "cached-environment" as import("@t3tools/contracts").EnvironmentId;
  const otherEnvironment = "other-environment" as import("@t3tools/contracts").EnvironmentId;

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
