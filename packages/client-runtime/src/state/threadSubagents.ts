import {
  isOrchestrationV2WorkActive,
  type EnvironmentId,
  type NodeId,
  type OrchestrationV2RemoteTaskChild,
  type OrchestrationV2Subagent,
  type OrchestrationV2ThreadShell,
  type ScopedThreadRef,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { ThreadStructure } from "./models.ts";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

type Subagent = OrchestrationV2Subagent;

export interface SubagentPillSegment {
  readonly label: string;
  readonly accessibilityLabel: string;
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

export function resolveRunningSubagentPillSegment(
  runningCount: number,
  resolve: MFunctionType = mFallback,
): SubagentPillSegment | null {
  if (runningCount === 0) return null;
  return {
    label: String(runningCount),
    accessibilityLabel: resolve(
      msg("{count, plural, one {{count} agent running} other {{count} agents running}}", {
        count: runningCount,
      }),
    ),
  };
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
