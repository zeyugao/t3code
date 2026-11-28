import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  PROJECT_EDIT_FILE_MAX_BYTES,
  type ProjectReadFileResult,
} from "@t3tools/contracts/project";
import * as Schema from "effect/Schema";

const FileEditTarget = Schema.Struct({
  environmentId: EnvironmentId,
  cwd: Schema.NonEmptyString,
  relativePath: Schema.NonEmptyString,
});
export type FileEditTarget = typeof FileEditTarget.Type;

const FileEditBase = Schema.Struct({
  revision: Schema.NonEmptyString,
  original: Schema.String,
  crlf: Schema.Boolean,
  bom: Schema.Boolean,
});
export type FileEditBase = typeof FileEditBase.Type;

const FileEditDraft = Schema.Struct({
  target: FileEditTarget,
  base: FileEditBase,
  text: Schema.String,
  caret: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type FileEditDraft = typeof FileEditDraft.Type;

export const FILE_EDIT_DRAFT_LIMIT = 8;
const decodeDraft = Schema.decodeUnknownOption(Schema.fromJsonString(FileEditDraft));

export function fileEditKey(target: FileEditTarget): string {
  return JSON.stringify([target.environmentId, target.cwd, target.relativePath]);
}

export function fileEditBase(data: ProjectReadFileResult | null): FileEditBase | null {
  if (!data?.revision || data.truncated || data.exists === false) return null;
  const crlf = data.contents.includes("\r\n");
  const remainder = crlf ? data.contents.replaceAll("\r\n", "") : data.contents;
  if (remainder.includes("\r") || (crlf && remainder.includes("\n"))) return null;
  return {
    revision: data.revision,
    original: crlf ? data.contents.replaceAll("\r\n", "\n") : data.contents,
    crlf,
    bom: data.hasUtf8Bom === true,
  };
}

export function fileEditContents(base: FileEditBase, text: string): string {
  const lf = text.replace(/\r\n?/g, "\n");
  return (base.bom ? "\uFEFF" : "") + (base.crlf ? lf.replaceAll("\n", "\r\n") : lf);
}

export function fileEditFits(contents: string): boolean {
  return (
    contents.length <= PROJECT_EDIT_FILE_MAX_BYTES &&
    new TextEncoder().encode(contents).length <= PROJECT_EDIT_FILE_MAX_BYTES
  );
}

export function fileEditCaretForLine(text: string, line: number): number {
  let offset = 0;
  for (let index = 1; index < line; index++) {
    const newline = text.indexOf("\n", offset);
    if (newline < 0) return text.length;
    offset = newline + 1;
  }
  return offset;
}

export function fileEditLineForCaret(text: string, caret: number): number {
  return text.slice(0, caret).split(/\r\n?|\n/).length;
}

export interface FileEditLease {
  readonly target: FileEditTarget;
  readonly id: number;
}

export interface FileEditSession {
  readonly initial: FileEditDraft;
  readonly lease: FileEditLease;
}

interface DraftPersistence {
  load: () => Promise<ReadonlyArray<string>>;
  write: (environmentId: EnvironmentId, key: string, payload: string | null) => Promise<void>;
  clear: (environmentId: EnvironmentId) => Promise<void>;
}

export function createFileEditDraftStore(persistence: DraftPersistence) {
  const drafts = new Map<string, FileEditDraft>();
  const listeners = new Set<() => void>();
  const leases = new Map<string, FileEditLease>();
  const inputs = new WeakMap<FileEditLease, FileEditDraft>();
  let nextLease = 0;
  const generations = new Map<EnvironmentId, number>();
  type Change = { target: FileEditTarget; draft: FileEditDraft | null };
  const queued = new Map<string, Change>();
  const failed = new Map<string, Change>();
  let draining: Promise<void> | null = null;
  let hydration: Promise<void> | null = null;
  let status: "loading" | "ready" | "unavailable" = "loading";

  const notify = () => listeners.forEach((listener) => listener());
  const generation = (environmentId: EnvironmentId) => generations.get(environmentId) ?? 0;
  const owns = (lease: FileEditLease) => leases.get(fileEditKey(lease.target)) === lease;
  const drain = () => {
    if (draining) return draining;
    draining = Promise.resolve().then(async () => {
      try {
        for (const [key, { target, draft }] of queued) {
          queued.delete(key);
          try {
            await persistence.write(
              target.environmentId,
              key,
              draft ? JSON.stringify(draft) : null,
            );
            if (failed.delete(key)) notify();
          } catch {
            if (!queued.has(key)) failed.set(key, { target, draft });
            notify();
          }
        }
      } finally {
        draining = null;
      }
    });
    return draining;
  };

  const enqueue = (target: FileEditTarget, draft: FileEditDraft | null) => {
    const key = fileEditKey(target);
    queued.set(key, { target, draft });
    void drain();
    notify();
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    status: () => status,
    hydrate() {
      if (hydration) return hydration;
      hydration = persistence.load().then(
        (rows) => {
          for (const row of rows) {
            const draft = decodeDraft(row);
            if (draft._tag === "Some" && generation(draft.value.target.environmentId) === 0) {
              drafts.set(fileEditKey(draft.value.target), draft.value);
            }
          }
          status = "ready";
          notify();
        },
        () => {
          hydration = null;
          status = "unavailable";
          notify();
        },
      );
      return hydration;
    },
    claim(target: FileEditTarget): FileEditLease {
      const lease = { target, id: ++nextLease };
      leases.set(fileEditKey(target), lease);
      notify();
      return lease;
    },
    owns,
    latestInput: (lease: FileEditLease) => inputs.get(lease),
    release(lease: FileEditLease) {
      inputs.delete(lease);
      if (owns(lease)) {
        leases.delete(fileEditKey(lease.target));
        notify();
      }
    },
    get: (key: string | null) => (key === null ? undefined : drafts.get(key)),
    failed: (key: string) => failed.has(key),
    paths: (environmentId: EnvironmentId, cwd: string) =>
      Array.from(drafts.values())
        .filter(({ target }) => target.environmentId === environmentId && target.cwd === cwd)
        .map(({ target }) => target.relativePath),
    count(environmentId?: EnvironmentId) {
      if (environmentId === undefined) return drafts.size;
      return Array.from(drafts.values()).filter(
        (draft) => draft.target.environmentId === environmentId,
      ).length;
    },
    set(draft: FileEditDraft, lease: FileEditLease) {
      const key = fileEditKey(draft.target);
      if (leases.get(key) !== lease) return;
      inputs.set(lease, draft);
      if (draft.text === draft.base.original) {
        if (drafts.delete(key)) enqueue(draft.target, null);
      } else {
        drafts.set(key, draft);
        enqueue(draft.target, draft);
      }
    },
    discard(target: FileEditTarget, expected: FileEditDraft) {
      const key = fileEditKey(target);
      if (drafts.get(key) !== expected) return false;
      drafts.delete(key);
      enqueue(target, null);
      return true;
    },
    flush() {
      for (const [key, change] of failed) if (!queued.has(key)) queued.set(key, change);
      if (queued.size > 0 || draining) return drain();
      return Promise.resolve();
    },
    async removeEnvironment(environmentId: EnvironmentId) {
      generations.set(environmentId, generation(environmentId) + 1);
      for (const [key, lease] of leases) {
        if (lease.target.environmentId !== environmentId) continue;
        inputs.delete(lease);
        leases.delete(key);
      }
      for (const [key, draft] of drafts)
        if (draft.target.environmentId === environmentId) drafts.delete(key);
      for (const [key, change] of queued)
        if (change.target.environmentId === environmentId) queued.delete(key);
      await draining;
      for (const [key, change] of failed)
        if (change.target.environmentId === environmentId) failed.delete(key);
      notify();
      await persistence.clear(environmentId);
    },
  };
}
