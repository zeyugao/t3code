import type {
  OrchestrationV2ThreadProjection,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { RelayAgentNotificationEvent } from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";

function laterThan(time: DateTime.Utc | null | undefined, iso: string): boolean {
  return time != null && time.epochMilliseconds > Date.parse(iso);
}

// A snapshot from before the request was created can also show an empty queue.
export function shellNotificationResolution(
  event: RelayAgentNotificationEvent,
  thread:
    | Pick<
        OrchestrationV2ThreadShell,
        "lastVisitedAt" | "latestUserAuthoredMessageAt" | "pendingRuntimeRequest" | "updatedAt"
      >
    | undefined,
): boolean | undefined {
  if (!thread) return undefined;
  if (event.kind === "run-ended") {
    return (thread.lastVisitedAt?.epochMilliseconds ?? -Infinity) >= Date.parse(event.completedAt);
  }
  if (thread.pendingRuntimeRequest?.id === event.requestId) return false;
  if (
    event.userCard === "link_request" &&
    laterThan(thread.latestUserAuthoredMessageAt, event.createdAt)
  ) {
    return true;
  }
  if (thread.pendingRuntimeRequest === null && laterThan(thread.updatedAt, event.createdAt)) {
    return true;
  }
  return undefined;
}

export function detailNotificationResolved(
  event: RelayAgentNotificationEvent,
  projection: OrchestrationV2ThreadProjection,
): boolean {
  if (event.kind === "run-ended") {
    return (
      (projection.thread.lastVisitedAt?.epochMilliseconds ?? -Infinity) >=
      Date.parse(event.completedAt)
    );
  }
  if (!event.userOnly) {
    const request = projection.runtimeRequests.find((request) => request.id === event.requestId);
    return request
      ? request.status !== "pending"
      : laterThan(projection.updatedAt, event.createdAt);
  }
  const card = projection.turnItems.find((item) => String(item.id) === event.requestId);
  if (card?.type !== "secret_request" && card?.type !== "link_request") return false;
  if (card.status !== "waiting") return true;
  if (card.type === "link_request") {
    const createdAt = card.startedAt ?? card.updatedAt;
    return projection.messages.some(
      (message) =>
        message.role === "user" &&
        message.createdBy === "user" &&
        !message.idleCompaction &&
        DateTime.isGreaterThan(message.updatedAt, createdAt),
    );
  }
  return projection.runs.some((run) => run.id === card.runId && run.completedAt !== null);
}
