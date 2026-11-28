import { describe, expect, it } from "vite-plus/test";
import { ThreadId, type OrchestrationV2Subagent } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  countRunningThreadAgents,
  isPreviousThreadAgentStatus,
  resolveCurrentSubagentRun,
  resolveRunningSubagentPillSegment,
} from "./threadSubagents.ts";

describe("thread agent relationships", () => {
  it("keeps pending and waiting agents in the active list and idle agents in history", () => {
    expect(["pending", "waiting", "running"].filter(isPreviousThreadAgentStatus)).toEqual([]);
    expect(
      ["completed", "idle", "failed", "interrupted"].filter(isPreviousThreadAgentStatus),
    ).toEqual(["completed", "idle", "failed", "interrupted"]);
  });

  it("uses the live relationship status for a child and counts running provider tasks once", () => {
    const local = [{ status: "running" }, { status: "completed" }, { status: "pending" }];
    const agents: ReadonlyArray<Pick<OrchestrationV2Subagent, "childThreadId" | "status">> = [
      { childThreadId: ThreadId.make("rerun"), status: "completed" },
      { childThreadId: ThreadId.make("already-finished"), status: "running" },
      { childThreadId: null, status: "running" },
      { childThreadId: null, status: "waiting" },
    ];
    const count = countRunningThreadAgents(local, agents);
    expect(resolveRunningSubagentPillSegment(count)).toEqual({
      label: "2",
      accessibilityLabel: "2 agents running",
    });
    expect(
      resolveRunningSubagentPillSegment(
        countRunningThreadAgents(
          [{ status: "waiting" }],
          [{ childThreadId: null, status: "completed" }],
        ),
      ),
    ).toBeNull();
  });

  it("uses the reused child's active run even when a newer queued run is the latest", () => {
    const completedAt = DateTime.makeUnsafe("2026-10-01T10:00:00Z");
    const activeStartedAt = DateTime.makeUnsafe("2026-10-01T10:01:00Z");
    const child = {
      status: "queued" as const,
      activityRunStatus: "running" as const,
      activityRunStartedAt: activeStartedAt,
      latestRunRequestedAt: DateTime.makeUnsafe("2026-10-01T10:02:00Z"),
    };

    expect(
      resolveCurrentSubagentRun("completed", DateTime.toEpochMillis(completedAt), child),
    ).toEqual({
      status: "running",
      startedAt: activeStartedAt,
      completedAt: null,
    });
    expect(
      resolveCurrentSubagentRun("running", DateTime.toEpochMillis(completedAt), child),
    ).toBeNull();
  });

  it("leaves settled timing alone until the child starts newer work", () => {
    const requestedAt = DateTime.makeUnsafe("2026-10-01T10:00:00Z");
    const completedAt = DateTime.makeUnsafe("2026-10-01T10:02:00Z");
    const lastActivityAt = DateTime.toEpochMillis(completedAt);

    expect(
      resolveCurrentSubagentRun("completed", lastActivityAt, {
        status: "completed",
        latestRunRequestedAt: requestedAt,
        latestRunCompletedAt: completedAt,
      }),
    ).toBeNull();
    expect(resolveCurrentSubagentRun("completed", lastActivityAt, { status: "queued" })).toEqual({
      status: "pending",
      startedAt: null,
      completedAt: null,
    });
  });
});
