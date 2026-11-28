import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import {
  createFileEditDraftStore,
  fileEditBase,
  fileEditContents,
  fileEditCaretForLine,
  fileEditKey,
  fileEditLineForCaret,
} from "./file-edit-draft";

const target = {
  environmentId: EnvironmentId.make("work"),
  cwd: "/repo",
  relativePath: "notes.md",
};
const read = {
  relativePath: target.relativePath,
  truncated: false,
  byteLength: 30,
  revision: "8".repeat(64),
};
const base = fileEditBase({ ...read, hasUtf8Bom: true, contents: "中文\r\n\tcode 🐈" })!;
const draft = { target, base, text: base.original.replace("code", "CODE"), caret: 4 };

describe("workspace file editing", () => {
  it("round-trips format and UTF-16 caret positions without normalizing file contents", () => {
    expect(fileEditContents(base, draft.text)).toBe("\uFEFF中文\r\n\tCODE 🐈");
    expect(fileEditLineForCaret(draft.text, fileEditCaretForLine(draft.text, 2))).toBe(2);
    expect(fileEditBase({ ...read, contents: "a\r\nb\nc" })).toBeNull();
    expect(fileEditBase({ ...read, revision: undefined, contents: "a" })).toBeNull();
    expect(fileEditBase({ ...read, truncated: true, contents: "a" })).toBeNull();
  });

  it("rehydrates the last dirty snapshot and prevents stale editor writes after unlink", async () => {
    const rows = new Map<string, string>();
    const persistence = {
      load: async () => [...rows.values()],
      write: async (_env: string, key: string, payload: string | null) => {
        if (payload === null) rows.delete(key);
        else rows.set(key, payload);
      },
      clear: async () => {
        rows.clear();
      },
    };
    const store = createFileEditDraftStore(persistence);
    await store.hydrate();
    const lease = store.claim(target);
    store.set(draft, lease);
    const second = { ...draft, text: draft.text + "!" };
    const newerLease = store.claim(target);
    store.set(second, newerLease);
    store.set({ ...draft, text: base.original, caret: 0 }, lease);
    expect(store.get(fileEditKey(target))).toEqual(second);
    expect(store.discard(target, draft)).toBe(false);
    await store.flush();
    const restarted = createFileEditDraftStore(persistence);
    await restarted.hydrate();
    expect(restarted.get(fileEditKey(target))).toEqual(second);
    const restartedLease = restarted.claim(target);
    const removal = restarted.removeEnvironment(target.environmentId);
    restarted.set(second, restartedLease);
    await removal;
    expect(rows.size).toBe(0);
    expect(restarted.get(fileEditKey(target))).toBeUndefined();
  });

  it("restores the latest input on remount, including a draft reverted to its original text", async () => {
    const store = createFileEditDraftStore({
      load: async () => [],
      write: async () => {},
      clear: async () => {},
    });
    await store.hydrate();
    const lease = store.claim(target);
    expect(store.latestInput(lease)).toBeUndefined();
    store.set(draft, lease);
    expect(store.latestInput(lease)).toEqual(draft);
    const reverted = { ...draft, text: base.original, caret: 2 };
    store.set(reverted, lease);
    expect(store.get(fileEditKey(target))).toBeUndefined();
    expect(store.latestInput(lease)).toEqual(reverted);
    store.release(lease);
    expect(store.latestInput(lease)).toBeUndefined();
  });

  it("persists an edit enqueued as the previous drain returns without requiring another flush", async () => {
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const writes: Array<string | null> = [];
    const store = createFileEditDraftStore({
      load: async () => [],
      write: (_, _key, payload) => {
        writes.push(payload);
        if (writes.length !== 1) return Promise.resolve();
        started.resolve();
        return release.promise;
      },
      clear: async () => {},
    });
    await store.hydrate();
    const lease = store.claim(target);
    store.set(draft, lease);
    const first = store.flush();
    await started.promise;
    release.resolve();
    await Promise.resolve();
    const last = { ...draft, text: draft.text + "last edit" };
    store.set(last, lease);
    await first;
    expect(writes).toEqual([JSON.stringify(draft), JSON.stringify(last)]);
  });

  it("keeps a draft in memory after a failed local write and retries the latest version", async () => {
    let available = false;
    let disk: string | null = null;
    const store = createFileEditDraftStore({
      load: async () => [],
      write: async (_, __, value) => {
        if (!available) throw new Error("Unable to write");
        disk = value;
      },
      clear: async () => {},
    });
    await store.hydrate();
    const key = fileEditKey(target);
    store.set(draft, store.claim(target));
    await store.flush();
    expect(store.failed(key)).toBe(true);
    expect(store.get(key)).toBe(draft);
    available = true;
    await store.flush();
    expect(store.failed(key)).toBe(false);
    expect(disk).toBe(JSON.stringify(draft));
  });
});
