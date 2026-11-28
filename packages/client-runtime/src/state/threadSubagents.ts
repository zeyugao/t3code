import {
  isOrchestrationV2WorkActive,
  type EnvironmentId,
  type NodeId,
  type OrchestrationV2RemoteTaskChild,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
  type OrchestrationV2ThreadProjection,
  type ScopedThreadRef,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { ThreadStructure } from "./models.ts";
import { copySorted } from "@t3tools/shared/Array";

import { resolveLinkedThreadOpen } from "../linkedThread.ts";
import { isActiveSubagentStatus, isTerminalSubagentStatus } from "./subagentRuntime.ts";
import { resolveActiveThreadRun } from "./threadWorkflows.ts";
import { mFallback, msg, plural, part } from "gt-i18n";
import type { M } from "gt-i18n";

type Projection = OrchestrationV2ThreadProjection;
type Subagent = OrchestrationV2Subagent;
type RunId = Projection["runs"][number]["id"];

export interface ThreadTurnSubagents {
  readonly runId: RunId | null;
  readonly turnActive: boolean;
  /** No later turn has run since these agents' turn. */
  readonly latestTurn: boolean;
  readonly subagents: ReadonlyArray<Subagent>;
  readonly liveCount: number;
  readonly settledCount: number;
}

export interface SubagentPillSegment {
  readonly label: string;
  readonly accessibilityLabel: string;
}

function orderKey(subagent: Subagent): number {
  return DateTime.toEpochMillis(subagent.startedAt ?? subagent.updatedAt);
}

export function deriveThreadTurnSubagents(
  projection: Pick<Projection, "runs" | "subagents">,
): ThreadTurnSubagents | null {
  const rolledBackRunIds = new Set(
    projection.runs.filter((run) => run.status === "rolled_back").map((run) => run.id),
  );
  const eligible = projection.subagents.filter(
    (subagent) => subagent.runId === null || !rolledBackRunIds.has(subagent.runId),
  );
  const [first] = eligible;
  if (first === undefined) return null;
  const activeRun = resolveActiveThreadRun(projection);
  const latestUpdated = eligible.reduce(
    (latest, subagent) =>
      DateTime.toEpochMillis(subagent.updatedAt) > DateTime.toEpochMillis(latest.updatedAt)
        ? subagent
        : latest,
    first,
  );
  // Ordinal, not array position: a reordered queue can leave the projection's runs out of order.
  // Queued and never-started runs have not replaced anything yet.
  const latestStartedRun = projection.runs.reduce<Projection["runs"][number] | null>(
    (latest, run) =>
      run.startedAt !== null &&
      !rolledBackRunIds.has(run.id) &&
      (latest === null || run.ordinal > latest.ordinal)
        ? run
        : latest,
    null,
  );
  const latestStartedRunHasAgents =
    latestStartedRun !== null &&
    eligible.some((subagent) => subagent.runId === latestStartedRun.id);
  const runId =
    activeRun?.id ?? (latestStartedRunHasAgents ? latestStartedRun.id : latestUpdated.runId);
  const subagents = copySorted(
    eligible.filter(
      (subagent) =>
        subagent.runId === runId ||
        isActiveSubagentStatus(subagent.status) ||
        subagent.workflow !== undefined,
    ),
    (left, right) => orderKey(left) - orderKey(right) || left.id.localeCompare(right.id),
  );
  if (subagents.length === 0) return null;

  let liveCount = 0;
  let settledCount = 0;
  for (const subagent of subagents) {
    if (isActiveSubagentStatus(subagent.status)) liveCount += 1;
    else if (isTerminalSubagentStatus(subagent.status)) settledCount += 1;
  }
  return {
    runId,
    turnActive: activeRun !== null,
    latestTurn: runId === null || latestStartedRun === null || runId === latestStartedRun.id,
    subagents,
    liveCount,
    settledCount,
  };
}

export function isPreviousThreadAgentStatus(status: string | null | undefined): boolean {
  return ["completed", "failed", "error", "cancelled", "interrupted", "idle"].includes(
    status ?? "",
  );
}

export function countRunningThreadAgents(
  local: ReadonlyArray<{ readonly status: string | null }>,
  projected: ReadonlyArray<Pick<Subagent, "childThreadId" | "status">>,
): number {
  return (
    local.filter((agent) => agent.status === "running").length +
    projected.filter((agent) => agent.childThreadId === null && agent.status === "running").length
  );
}

/** A reused child gets its current timing from the shell, once the original task has settled. */
export function resolveCurrentSubagentRun(
  status: Subagent["status"],
  lastActivityAt: number,
  child:
    | Pick<
        OrchestrationV2ThreadShell,
        | "status"
        | "activityRunStatus"
        | "activityRunStartedAt"
        | "latestRunRequestedAt"
        | "latestRunStartedAt"
        | "latestRunCompletedAt"
      >
    | null
    | undefined,
): Pick<Subagent, "status" | "startedAt" | "completedAt"> | null {
  if (!child || isOrchestrationV2WorkActive(status)) return null;
  const live = child.activityRunStatus ?? (child.status === "queued" ? "queued" : null);
  const newer =
    child.latestRunRequestedAt &&
    DateTime.toEpochMillis(child.latestRunRequestedAt) > lastActivityAt;
  if (!live && !newer) return null;
  const next = live ?? child.status;
  return {
    status:
      next === "preparing" || next === "starting" || next === "queued"
        ? "pending"
        : next === "rolled_back"
          ? "interrupted"
          : next,
    startedAt: (live ? child.activityRunStartedAt : child.latestRunStartedAt) ?? null,
    completedAt: live ? null : (child.latestRunCompletedAt ?? null),
  };
}

export function resolveSubagentPillSegment(
  turn: ThreadTurnSubagents | null,
  resolve: M = mFallback,
): SubagentPillSegment | null {
  if (turn === null) return null;
  // Finished agents stay reachable until a later turn replaces them; workflows always stay reachable.
  if (
    !turn.turnActive &&
    !turn.latestTurn &&
    turn.liveCount === 0 &&
    !turn.subagents.some((subagent) => subagent.workflow !== undefined)
  ) {
    return null;
  }
  const total = turn.subagents.length;
  if (turn.liveCount > 0) {
    return {
      label: `${turn.liveCount}/${total}`,
      accessibilityLabel: resolve(
        msg`${plural(
          { total },
          {
            one: part`${{ live: turn.liveCount }} of ${{ total }} agent working`,
            other: part`${{ live: turn.liveCount }} of ${{ total }} agents working`,
          },
        )}`,
      ),
    };
  }
  return {
    label: resolve(msg`${{ count: turn.settledCount }} done`),
    accessibilityLabel: resolve(
      msg`${plural(
        { count: turn.settledCount },
        {
          one: part`${{ count: turn.settledCount }} agent done`,
          other: part`${{ count: turn.settledCount }} agents done`,
        },
      )}`,
    ),
  };
}

export function resolveRunningSubagentPillSegment(
  runningCount: number,
  resolve: M = mFallback,
): SubagentPillSegment | null {
  if (runningCount === 0) return null;
  return {
    label: String(runningCount),
    accessibilityLabel: resolve(
      msg`${plural(
        { count: runningCount },
        {
          one: part`${{ count: runningCount }} agent running`,
          other: part`${{ count: runningCount }} agents running`,
        },
      )}`,
    ),
  };
}

export interface SubagentThreadTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  /** Set when the thread is read through the environment that links to it, not opened there. */
  readonly linked?: { readonly viaEnvironmentId: EnvironmentId; readonly label: string };
}

/**
 * Where an agent's thread opens: here, in the linked environment that runs it when this app is
 * connected there, or read-only through this environment's link. Once the link is gone a saved
 * environment opens in place, where the app can reconnect to it; with neither, the read-only view
 * says what to link again. Null when there is no thread.
 */
export function subagentThreadTarget(
  subagent: Pick<Subagent, "childThreadId" | "remoteChild">,
  environmentId: EnvironmentId,
  ownConnection: (environmentId: EnvironmentId) => { readonly connected: boolean } | undefined,
  /** Whether `environmentId` still holds a link to the given environment. */
  isLinked: (environmentId: EnvironmentId) => boolean,
): SubagentThreadTarget | null {
  if (subagent.childThreadId !== null) {
    return { environmentId, threadId: subagent.childThreadId };
  }
  const remote = subagent.remoteChild;
  if (remote === undefined) return null;
  const target = { environmentId: remote.environmentId, threadId: remote.threadId };
  const open = resolveLinkedThreadOpen({
    environmentId: remote.environmentId,
    viaEnvironmentId: environmentId,
    own: ownConnection(remote.environmentId),
    linked: isLinked(remote.environmentId),
  });
  return open === "direct"
    ? target
    : { ...target, linked: { viaEnvironmentId: environmentId, label: remote.label } };
}

/** How an agent row's Stop reaches the agent, or null when it offers none. */
export function resolveSubagentStopTarget(
  subagent: Pick<
    Subagent,
    | "id"
    | "threadId"
    | "childThreadId"
    | "status"
    | "origin"
    | "driver"
    | "runId"
    | "nativeTaskRef"
    | "workflow"
  >,
) {
  if (!isActiveSubagentStatus(subagent.status)) return null;
  if (subagent.workflow !== undefined) {
    return subagent.status === "running" &&
      subagent.origin === "provider_native" &&
      subagent.driver === "claudeAgent" &&
      Boolean(subagent.nativeTaskRef?.nativeId)
      ? {
          kind: "workflow" as const,
          input: { threadId: subagent.threadId, subagentId: subagent.id },
        }
      : null;
  }
  if (subagent.origin === "app_owned" && subagent.childThreadId !== null) {
    return {
      kind: "subagent" as const,
      input: { threadId: subagent.threadId, subagentId: subagent.id },
    };
  }
  if (
    subagent.origin === "provider_native" &&
    subagent.driver === "claudeAgent" &&
    subagent.runId !== null &&
    subagent.nativeTaskRef?.strength === "strong" &&
    subagent.nativeTaskRef.nativeId !== null
  ) {
    return {
      kind: "subagent" as const,
      input: { threadId: subagent.threadId, subagentId: subagent.id },
    };
  }
  return null;
}

interface SubagentChild {
  readonly threadId: ThreadId;
  /** Set when the task ran on a linked environment, which holds its thread. */
  readonly environmentId?: EnvironmentId;
  readonly title: string | null | undefined;
}

/**
 * The subagents a response reported on, read once on demand so a timeline row does not subscribe
 * to the thread for it. A result reaches the thread as a message from the subagent's thread or as
 * a completion notice, at the start of a run or steered into one, so the inputs just before the
 * response decide it. Turn items are read because older history loads nothing else.
 */
export function resolveResponseSubagents(
  ref: ScopedThreadRef,
  projection: Pick<ThreadStructure, "visibleTurnItems" | "subagents" | "messages">,
  itemId: TurnItemId,
  threadTitle: (ref: ScopedThreadRef) => string | undefined,
): ReadonlyArray<Omit<SubagentChild, "title"> & { readonly title: string }> {
  const items = projection.visibleTurnItems;
  const isInput = (index: number) => {
    const type = items[index]?.item.type;
    return type === "user_message" || type === "notification";
  };
  let index = items.findIndex((projected) => projected.sourceItemId === itemId) - 1;
  while (index >= 0 && !isInput(index)) index -= 1;

  const byTask = new Map<NodeId, SubagentChild>();
  const local = new Map<ThreadId, SubagentChild>();
  const remember = (
    taskId: NodeId,
    childThreadId: ThreadId | null,
    remote: OrchestrationV2RemoteTaskChild | undefined,
    title: string | null,
  ) => {
    if (childThreadId !== null) {
      const child = { threadId: childThreadId, title };
      byTask.set(taskId, child);
      local.set(childThreadId, child);
    } else if (remote) {
      // A task sent to a linked environment has no thread here; its thread lives there.
      const { threadId, environmentId } = remote;
      byTask.set(taskId, { threadId, environmentId, title: title ?? remote.title });
    }
  };
  for (const { item } of items) {
    if (item.type === "subagent") {
      remember(item.subagentId, item.childThreadId, item.remoteChild, null);
    }
  }
  for (const subagent of projection.subagents) {
    remember(subagent.id, subagent.childThreadId, subagent.remoteChild, subagent.title);
  }

  const found = new Map<string, SubagentChild>();
  const add = (child: SubagentChild | undefined) => {
    if (child) found.set(`${child.environmentId ?? ""}:${child.threadId}`, child);
  };
  for (; index >= 0 && isInput(index); index -= 1) {
    const item = items[index]!.item;
    if (item.type === "notification") {
      // A notice names its child itself, so it counts even when the task is no longer loaded.
      if ("childThreadId" in item.source && item.source.childThreadId !== undefined) {
        const threadId = item.source.childThreadId;
        add(local.get(threadId) ?? { threadId, title: null });
      }
      for (const taskId of "taskIds" in item.source ? item.source.taskIds : []) {
        add(byTask.get(taskId));
      }
    } else if (item.type === "user_message") {
      const message = projection.messages.find(({ id }) => id === item.messageId);
      for (const taskId of message?.delegatedCompletion?.taskIds ?? []) add(byTask.get(taskId));
      // A sender counts only as this thread's subagent: a child's first message comes from its parent.
      if (item.senderThreadId !== undefined) add(local.get(item.senderThreadId));
    }
  }
  return [...found.values()].map(({ title, ...child }) => ({
    ...child,
    title:
      title?.trim() ||
      threadTitle({
        environmentId: child.environmentId ?? ref.environmentId,
        threadId: child.threadId,
      })?.trim() ||
      // oxlint-disable-next-line t3code/no-untranslated-copy -- fallback title sent to the agent
      "Agent",
  }));
}
