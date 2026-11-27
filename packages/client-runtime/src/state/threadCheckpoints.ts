import type {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  CommandId,
  MessageId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
} from "@t3tools/contracts/baseSchemas";
import {
  findProviderHandoffAtRewindBoundary,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2CheckpointFileTotals,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { needsWorkspaceBasenameLookup } from "../workspaceBasenameLookup.ts";
import {
  deriveTurnRepositoryChanges,
  isRelativePathInsideFolder,
  repositoryCheckpointScopeIds,
  repositoryFilePath,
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
    // A revert keeps the checkpoints of the turns it discarded, marked stale.
    if (
      checkpoint.appRunOrdinal === null ||
      checkpoint.runId === null ||
      checkpoint.status === "stale"
    )
      return [];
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

interface ChangedPaths {
  readonly paths: ReadonlySet<string>;
  /** A turn that lists only some of its files can hide another file with the same name. */
  readonly truncated: boolean;
}

// Every file link in every mounted reply asks; a checkpoint summary never changes once it lands.
const changedPathsBySummary = new WeakMap<object, ChangedPaths>();

function changedPathsOf(
  summary: Pick<ThreadCheckpointSummary, "files" | "filesTotal"> & {
    readonly repositories?: ReadonlyArray<
      Pick<TurnRepositoryChanges, "cwd" | "relativePath" | "files" | "filesTotal">
    >;
  },
): ChangedPaths {
  const cached = changedPathsBySummary.get(summary);
  if (cached !== undefined) return cached;
  // Links resolve in the thread's folder, so a repository outside it neither matches nor hides one.
  const repositories = (summary.repositories ?? []).filter(
    (repository): repository is typeof repository & { readonly relativePath: string } =>
      repository.relativePath !== undefined &&
      isRelativePathInsideFolder(repository.relativePath, repository.cwd),
  );
  const changed: ChangedPaths = {
    paths: new Set([
      ...summary.files.map((file) => file.path),
      ...repositories.flatMap(({ relativePath, files }) =>
        files.map((file) => repositoryFilePath(relativePath, file.path)),
      ),
    ]),
    truncated:
      summary.filesTotal !== undefined ||
      repositories.some((repository) => repository.filesTotal !== undefined),
  };
  changedPathsBySummary.set(summary, changed);
  return changed;
}

/**
 * The latest turn that changed a chat file link's path, and that file's path in its diff. A bare
 * name (`user.ts`) can mean a file anywhere in the tree, as the files viewer reads it, so it counts
 * when exactly one changed file ends with it; a path must match exactly, less any leading `./`.
 */
export function findLatestTurnChangingFile<
  Summary extends Pick<ThreadCheckpointSummary, "files" | "filesTotal"> & {
    readonly repositories?: ReadonlyArray<
      Pick<TurnRepositoryChanges, "cwd" | "relativePath" | "files" | "filesTotal">
    >;
  },
>(
  summaries: ReadonlyArray<Summary>,
  writtenPath: string,
): { readonly summary: Summary; readonly path: string } | null {
  // Checkpoints list `src/foo.ts`; a link can say `./src/foo.ts`.
  const linkPath = writtenPath.replace(/^(?:\.\/)+/, "");
  for (let index = summaries.length - 1; index >= 0; index--) {
    const summary = summaries[index]!;
    const { paths, truncated } = changedPathsOf(summary);
    let found: ReadonlyArray<string> = [];
    if (paths.has(linkPath)) found = [linkPath];
    else if (needsWorkspaceBasenameLookup(linkPath)) {
      const suffix = `/${linkPath}`;
      const matches: Array<string> = [];
      for (const changed of paths) if (changed.endsWith(suffix)) matches.push(changed);
      found = matches;
    }
    const [path] = found;
    if (found.length === 1 && path !== undefined && (path === linkPath || !truncated)) {
      return { summary, path };
    }
    // Never fall back to an older turn past an ambiguous or incomplete one.
    if (found.length > 0 || truncated) return null;
  }
  return null;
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
  turnCount: number | undefined,
): OrchestrationV2Checkpoint | undefined {
  if (projection == null || turnCount === undefined) return undefined;
  // A tracked repository's baseline also sits at ordinal zero; it is never a rewind target.
  const repositoryScopeIds = repositoryCheckpointScopeIds(projection.checkpointScopes);
  return projection.checkpoints.findLast(
    (checkpoint) =>
      !repositoryScopeIds.has(checkpoint.scopeId) &&
      isRewindableCheckpoint(checkpoint) &&
      rewindCheckpointTurnCount(checkpoint) === turnCount &&
      (checkpoint.appRunOrdinal !== null ||
        turnCount === 0 ||
        checkpoint.conversationOnly === true),
  );
}

export function rewindCheckpointTurnCount(
  checkpoint: Pick<OrchestrationV2Checkpoint, "appRunOrdinal" | "ordinalWithinScope">,
): number {
  return checkpoint.appRunOrdinal ?? checkpoint.ordinalWithinScope;
}

function isSettledRewindRun(run: Pick<OrchestrationV2ThreadProjection["runs"][number], "status">) {
  return (
    run.status === "completed" ||
    run.status === "interrupted" ||
    run.status === "failed" ||
    run.status === "cancelled"
  );
}

type RewindProviderProjection = {
  readonly thread: Pick<OrchestrationV2ThreadProjection["thread"], "activeProviderThreadId"> & {
    readonly modelSelection: Pick<
      OrchestrationV2ThreadProjection["thread"]["modelSelection"],
      "instanceId"
    >;
  };
  readonly providerThreads: ReadonlyArray<
    Pick<
      OrchestrationV2ThreadProjection["providerThreads"][number],
      "id" | "providerInstanceId" | "providerSessionId" | "firstRunOrdinal"
    >
  >;
  readonly providerTurns: ReadonlyArray<
    Pick<
      OrchestrationV2ThreadProjection["providerTurns"][number],
      "id" | "providerThreadId" | "runAttemptId" | "ordinal"
    >
  >;
  readonly attempts: ReadonlyArray<
    Pick<OrchestrationV2ThreadProjection["attempts"][number], "id" | "providerTurnId">
  >;
};

type RewindRun = Pick<
  OrchestrationV2ThreadProjection["runs"][number],
  "id" | "ordinal" | "activeAttemptId" | "status" | "checkpointId" | "providerThreadId"
>;

type RewindCheckpointProjection = RewindProviderProjection &
  Pick<OrchestrationV2ThreadProjection, "checkpoints" | "checkpointScopes" | "contextHandoffs">;

function activeRewindProvider(projection: RewindProviderProjection) {
  const provider = projection.providerThreads.find(
    (thread) => thread.id === projection.thread.activeProviderThreadId,
  );
  return provider?.providerSessionId &&
    provider.providerInstanceId === projection.thread.modelSelection.instanceId
    ? provider
    : null;
}

/** A predecessor pins a rewind through its provider turn or the first destination handoff. */
export function deriveAvailableRevertTurnCounts(
  projection: (RewindCheckpointProjection & { readonly runs: ReadonlyArray<RewindRun> }) | null,
) {
  const available = new Map<RunId | null, number>();
  if (projection === null) return available;
  const provider = activeRewindProvider(projection);
  if (provider === null) return available;

  available.set(null, 0);
  const captured = new Set(
    projection.checkpoints.flatMap((checkpoint) =>
      checkpoint.runId !== null &&
      checkpoint.appRunOrdinal !== null &&
      isRewindableCheckpoint(checkpoint)
        ? [checkpoint.runId]
        : [],
    ),
  );
  const namedTurns = new Map(
    projection.attempts.map(({ id, providerTurnId }) => [id, providerTurnId]),
  );
  type Turn = RewindProviderProjection["providerTurns"][number];
  const turnsById = new Map<ProviderTurnId, Turn>();
  const latestByAttempt = new Map<RunAttemptId, Turn>();
  for (const turn of projection.providerTurns) {
    turnsById.set(turn.id, turn);
    if (turn.runAttemptId === null) continue;
    const latest = latestByAttempt.get(turn.runAttemptId);
    if (latest === undefined || turn.ordinal > latest.ordinal) {
      latestByAttempt.set(turn.runAttemptId, turn);
    }
  }
  for (const run of projection.runs) {
    const { activeAttemptId, ordinal, status } = run;
    if (status === "rolled_back") continue;
    if (
      provider.firstRunOrdinal === ordinal + 1 &&
      findProviderHandoffAtRewindBoundary(provider, run, projection.contextHandoffs)?.delivery
        ?.status === "inline" &&
      findRevertCheckpoint(projection, ordinal)?.conversationOnly
    ) {
      available.set(run.id, ordinal);
    }
    if (activeAttemptId === null || !captured.has(run.id)) continue;
    const namedTurn = namedTurns.get(activeAttemptId);
    const turn =
      latestByAttempt.get(activeAttemptId) ??
      (namedTurn == null ? undefined : turnsById.get(namedTurn));
    if (turn?.providerThreadId === provider.id) available.set(run.id, ordinal);
  }
  return available;
}

export function deriveThreadRewindTargets(
  projection: RewindCheckpointProjection & {
    readonly runs: ReadonlyArray<
      RewindRun &
        Pick<
          OrchestrationV2ThreadProjection["runs"][number],
          "rewindPredecessorOrdinal" | "startedAt" | "userMessageId"
        >
    >;
  },
  hasMoreHistory: boolean,
) {
  const provider = activeRewindProvider(projection);
  if (provider === null) return null;
  const runs = [...projection.runs].sort((a, b) => a.ordinal - b.ordinal);
  const latestRunId = runs.findLast((run) => run.status !== "rolled_back")?.id;
  if (
    latestRunId === undefined ||
    runs.some((run) => run.status !== "rolled_back" && !isSettledRewindRun(run))
  )
    return null;

  const byMessageId = new Map<MessageId, OrchestrationV2Checkpoint>();
  const available = new Set(deriveAvailableRevertTurnCounts(projection).values());
  const scopes = repositoryCheckpointScopeIds(projection.checkpointScopes);
  const checkpoints = new Map<number, OrchestrationV2Checkpoint>();
  for (const checkpoint of projection.checkpoints) {
    if (scopes.has(checkpoint.scopeId) || !isRewindableCheckpoint(checkpoint)) continue;
    if (
      checkpoint.appRunOrdinal !== null ||
      checkpoint.ordinalWithinScope === 0 ||
      checkpoint.conversationOnly === true
    )
      checkpoints.set(rewindCheckpointTurnCount(checkpoint), checkpoint);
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
    // Older activity can be paged out even when the host proves this is the first kept run.
    const ordinal =
      run.rewindPredecessorOrdinal !== undefined
        ? (run.rewindPredecessorOrdinal ?? 0)
        : predecessorKnown && (previous !== undefined || !hasMoreHistory)
          ? (previous?.ordinal ?? 0)
          : undefined;
    if (
      ordinal !== undefined &&
      ordinal < run.ordinal &&
      (previous === undefined || previous.ordinal <= ordinal) &&
      available.has(ordinal)
    ) {
      const target = checkpoints.get(ordinal);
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
  resolveMessage: M,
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
              ((turnCount === 0 || initialProviderThread?.firstRunOrdinal === turnCount + 1) &&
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
