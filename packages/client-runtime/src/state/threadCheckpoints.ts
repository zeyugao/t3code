import type {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  CommandId,
  MessageId,
  OrchestrationV2Checkpoint,
  OrchestrationV2CheckpointFileTotals,
  OrchestrationV2ThreadProjection,
  RunId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import type { Atom, AtomRegistry } from "effect/reactivity";
import { msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import {
  deriveTurnRepositoryChanges,
  repositoryCheckpointScopeIds,
  type TurnRepositoryChanges,
} from "./threadRepositories.ts";

export interface ThreadCheckpointSummary {
  readonly checkpointId?: CheckpointId;
  readonly scopeId?: CheckpointScopeId;
  readonly runId: RunId;
  readonly checkpointTurnCount: number;
  readonly checkpointRef: CheckpointRef;
  readonly status: "ready" | "missing" | "error" | "stale";
  /** A prefix of the changed files when `filesTotal` is set; see `changedFileTotals`. */
  readonly files: ReadonlyArray<{
    readonly path: string;
    readonly kind: string;
    readonly additions: number;
    readonly deletions: number;
  }>;
  readonly filesTotal?: OrchestrationV2CheckpointFileTotals;
  /**
   * Tracked repositories this turn changed, by name; set only when there are any. `files` above
   * stays the thread folder's own, so a turn can have repositories while `status` is `missing`.
   */
  readonly repositories?: ReadonlyArray<TurnRepositoryChanges>;
  readonly assistantMessageId: MessageId | null;
  readonly completedAt: string;
}

export function deriveThreadCheckpointSummaries(
  projection: Pick<OrchestrationV2ThreadProjection, "checkpoints" | "messages"> &
    Partial<Pick<OrchestrationV2ThreadProjection, "checkpointScopes">>,
): ReadonlyArray<ThreadCheckpointSummary> {
  const repositoriesByRun =
    projection.checkpointScopes === undefined
      ? undefined
      : deriveTurnRepositoryChanges({
          checkpoints: projection.checkpoints,
          checkpointScopes: projection.checkpointScopes,
        });
  let assistantMessageIdsByRun: Map<RunId, MessageId | null | undefined> | undefined;
  let nextMessageIndex = -1;
  return projection.checkpoints.flatMap((checkpoint) => {
    if (checkpoint.appRunOrdinal === null || checkpoint.runId === null) return [];
    const messages = projection.messages;
    if (assistantMessageIdsByRun === undefined) {
      assistantMessageIdsByRun = new Map();
      for (const entry of projection.checkpoints) {
        if (entry.appRunOrdinal !== null && entry.runId !== null) {
          assistantMessageIdsByRun.set(entry.runId, undefined);
        }
      }
      nextMessageIndex = messages.length - 1;
    }
    // Resume the reverse scan only as far as this checkpoint needs. Recent
    // checkpoints must not force a traversal of unrelated older history.
    while (nextMessageIndex >= 0 && assistantMessageIdsByRun.get(checkpoint.runId) === undefined) {
      const message = messages[nextMessageIndex--]!;
      const { runId, role } = message;
      if (
        role === "assistant" &&
        runId !== null &&
        assistantMessageIdsByRun.has(runId) &&
        assistantMessageIdsByRun.get(runId) === undefined
      ) {
        assistantMessageIdsByRun.set(runId, message.id ?? null);
      }
    }
    const assistantMessageId = assistantMessageIdsByRun.get(checkpoint.runId) ?? null;
    const repositories = repositoriesByRun?.get(checkpoint.runId);
    return [
      {
        checkpointId: checkpoint.id,
        scopeId: checkpoint.scopeId,
        runId: checkpoint.runId,
        checkpointTurnCount: checkpoint.appRunOrdinal,
        checkpointRef: checkpoint.ref,
        status: checkpoint.status,
        files: checkpoint.files,
        ...(checkpoint.filesTotal === undefined ? {} : { filesTotal: checkpoint.filesTotal }),
        ...(repositories === undefined ? {} : { repositories }),
        assistantMessageId,
        completedAt: DateTime.formatIso(checkpoint.capturedAt),
      },
    ];
  });
}

// A missing or failed snapshot (no git, a side chat, a capture error) still pins a
// conversation position; only restoring files needs a ready one.
export function isRewindableCheckpoint(checkpoint: Pick<OrchestrationV2Checkpoint, "status">) {
  return checkpoint.status !== "stale";
}

export function findRevertCheckpoint(
  projection:
    | Pick<OrchestrationV2ThreadProjection, "checkpoints" | "checkpointScopes">
    | null
    | undefined,
  turnCount: number,
): OrchestrationV2Checkpoint | undefined {
  if (projection == null) return undefined;
  // A tracked repository's baseline also sits at ordinal zero; it is never a rewind target.
  const repositoryScopeIds = repositoryCheckpointScopeIds(projection.checkpointScopes);
  return projection.checkpoints.findLast(
    (checkpoint) =>
      !repositoryScopeIds.has(checkpoint.scopeId) &&
      isRewindableCheckpoint(checkpoint) &&
      (turnCount === 0
        ? checkpoint.ordinalWithinScope === 0 && checkpoint.appRunOrdinal === null
        : checkpoint.appRunOrdinal === turnCount),
  );
}

function isSettledRewindRun(run: Pick<OrchestrationV2ThreadProjection["runs"][number], "status">) {
  return (
    run.status === "completed" ||
    run.status === "interrupted" ||
    run.status === "failed" ||
    run.status === "cancelled"
  );
}

export function deriveThreadRewindTargets(
  projection: Pick<OrchestrationV2ThreadProjection, "checkpoints" | "checkpointScopes"> & {
    readonly thread: Pick<OrchestrationV2ThreadProjection["thread"], "activeProviderThreadId">;
    readonly providerThreads: ReadonlyArray<
      Pick<OrchestrationV2ThreadProjection["providerThreads"][number], "id" | "providerSessionId">
    >;
    readonly runs: ReadonlyArray<
      Pick<
        OrchestrationV2ThreadProjection["runs"][number],
        | "id"
        | "ordinal"
        | "rewindPredecessorOrdinal"
        | "status"
        | "startedAt"
        | "providerThreadId"
        | "userMessageId"
      >
    >;
  },
  hasMoreHistory: boolean,
) {
  const provider = projection.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  if (!provider?.providerSessionId) return null;
  const runs = [...projection.runs].sort((a, b) => a.ordinal - b.ordinal);
  const latestRunId = runs.findLast((run) => run.status !== "rolled_back")?.id;
  if (
    latestRunId === undefined ||
    runs.some((run) => run.status !== "rolled_back" && !isSettledRewindRun(run))
  )
    return null;

  const byMessageId = new Map<MessageId, OrchestrationV2Checkpoint>();
  const scopes = repositoryCheckpointScopeIds(projection.checkpointScopes);
  const checkpoints = new Map<number, OrchestrationV2Checkpoint>();
  for (const checkpoint of projection.checkpoints) {
    if (scopes.has(checkpoint.scopeId) || !isRewindableCheckpoint(checkpoint)) continue;
    if (checkpoint.appRunOrdinal !== null) checkpoints.set(checkpoint.appRunOrdinal, checkpoint);
    else if (checkpoint.ordinalWithinScope === 0) checkpoints.set(0, checkpoint);
  }
  let previous: (typeof runs)[number] | undefined;
  let nextOrdinal = 1;
  let predecessorKnown = true;
  for (const run of runs) {
    // History pages add timeline rows, not run records. A gap cannot prove a rewind target.
    predecessorKnown &&= run.ordinal === nextOrdinal;
    nextOrdinal = run.ordinal + 1;
    if (run.status === "rolled_back" || (run.status === "cancelled" && run.startedAt === null)) {
      continue;
    }
    const hasPredecessor =
      run.rewindPredecessorOrdinal === undefined
        ? predecessorKnown
        : run.rewindPredecessorOrdinal === (previous?.ordinal ?? null);
    if (hasPredecessor && run.providerThreadId === provider.id) {
      const target =
        previous === undefined
          ? hasMoreHistory
            ? undefined
            : checkpoints.get(0)
          : previous.providerThreadId === provider.id
            ? checkpoints.get(previous.ordinal)
            : undefined;
      if (target !== undefined) byMessageId.set(run.userMessageId, target);
    }
    previous = run;
    predecessorKnown = true;
  }
  return { byMessageId, providerThreadId: provider.id, latestRunId };
}

type RewindProjection = Pick<OrchestrationV2ThreadProjection, "runs" | "providerThreads"> & {
  readonly thread: Pick<
    OrchestrationV2ThreadProjection["thread"],
    "id" | "activeProviderThreadId" | "rollbackFailure" | "rollbackUnrestored"
  >;
};

export async function waitForRevertedMessage(
  registry: AtomRegistry.AtomRegistry,
  threadAtom: Atom.Atom<{ readonly data: Option.Option<RewindProjection> }>,
  turnCount: number,
  requestId: CommandId,
  revert: () => Promise<void>,
  resolveMessage: MFunctionType,
  timeoutMs = 120_000,
): Promise<ReadonlyArray<string>> {
  const readProjection = () => Option.getOrNull(registry.get(threadAtom).data);
  const initial = readProjection();
  const providerThreadId = initial?.thread.activeProviderThreadId;
  const initialProviderThread = initial?.providerThreads.find(
    (providerThread) => providerThread.id === providerThreadId,
  );
  const initialProviderThreadIds = new Set(initial?.providerThreads.map((thread) => thread.id));
  // Paging can omit the source run. Rollback commits the entire settled suffix atomically.
  const witness = initial?.runs.reduce<(typeof initial.runs)[number] | undefined>((latest, run) => {
    if (run.ordinal <= turnCount || !isSettledRewindRun(run)) return latest;
    return latest === undefined || run.ordinal > latest.ordinal ? run : latest;
  }, undefined);
  if (witness === undefined) {
    throw new Error(
      resolveMessage(msg("The thread has changed. Select a message to rewind again.")),
    );
  }
  return new Promise<ReadonlyArray<string>>((resolve, reject) => {
    let settled = false;
    let accepted = false;
    let unsubscribe = () => {};
    const timeout = Effect.runFork(
      Effect.sleep(timeoutMs).pipe(
        Effect.map(() => {
          finish(new Error(resolveMessage(msg("Timed out waiting for the thread to rewind."))));
        }),
      ),
    );
    const finish = (error?: unknown) => {
      if (settled) return;
      settled = true;
      Effect.runFork(Fiber.interrupt(timeout));
      unsubscribe();
      if (error !== undefined) return reject(error);
      const unrestored = readProjection()?.thread.rollbackUnrestored;
      resolve(unrestored?.requestId === requestId ? unrestored.repositories : []);
    };
    const inspect = () => {
      const thread = readProjection();
      if (!thread) return;
      const failure = thread.thread.rollbackFailure;
      if (failure?.requestId === requestId) {
        finish(new Error(failure.message));
        return;
      }
      if (
        accepted &&
        thread.providerThreads.some(
          (providerThread) =>
            (providerThread.id === providerThreadId ||
              // Claude resets to a fresh root session when rewinding to thread start.
              (turnCount === 0 &&
                providerThread.ownerNodeId === null &&
                providerThread.appThreadId === initial?.thread.id &&
                providerThread.providerInstanceId === initialProviderThread?.providerInstanceId &&
                !initialProviderThreadIds.has(providerThread.id))) &&
            providerThread.lastRunOrdinal === (turnCount === 0 ? null : turnCount),
        ) &&
        thread.runs.some((run) => run.id === witness.id && run.status === "rolled_back")
      )
        finish();
    };
    unsubscribe = registry.subscribe(threadAtom, inspect);
    Promise.resolve()
      .then(revert)
      .then(() => {
        accepted = true;
        inspect();
      }, finish);
  });
}
