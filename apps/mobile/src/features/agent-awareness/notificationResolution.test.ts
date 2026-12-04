import { RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { RelayAgentNotificationEvent } from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { shellNotificationResolution } from "./notificationResolution";

const t0 = DateTime.makeUnsafe("2026-12-04T10:00:00Z");
const t1 = DateTime.add(t0, { seconds: 1 });
const t2 = DateTime.add(t0, { seconds: 2 });
const shell = { lastVisitedAt: t1, updatedAt: t1, pendingRuntimeRequest: null };
const request: RelayAgentNotificationEvent = {
  kind: "request",
  threadId: ThreadId.make("thread"),
  requestId: RuntimeRequestId.make("approval"),
  createdAt: DateTime.formatIso(t1),
};

describe("notification resolution", () => {
  it("clears only the results at or below the synced visit watermark", () => {
    expect(
      shellNotificationResolution(
        { kind: "run-ended", completedAt: DateTime.formatIso(t0) },
        shell,
      ),
    ).toBe(true);
    expect(
      shellNotificationResolution(
        { kind: "run-ended", completedAt: DateTime.formatIso(t1) },
        shell,
      ),
    ).toBe(true);
    expect(
      shellNotificationResolution(
        { kind: "run-ended", completedAt: DateTime.formatIso(t2) },
        shell,
      ),
    ).toBe(false);
  });

  it("requires a newer snapshot, and reads an exact request when a different one is pending", () => {
    expect(shellNotificationResolution(request, undefined)).toBeUndefined();
    expect(shellNotificationResolution(request, shell)).toBeUndefined();
    expect(shellNotificationResolution(request, { ...shell, updatedAt: t2 })).toBe(true);
    const pending = { id: request.requestId, kind: "user_input" as const, createdAt: t1 };
    expect(
      shellNotificationResolution(request, {
        ...shell,
        updatedAt: t2,
        pendingRuntimeRequest: pending,
      }),
    ).toBe(false);
    expect(
      shellNotificationResolution(request, {
        ...shell,
        updatedAt: t2,
        pendingRuntimeRequest: { ...pending, id: RuntimeRequestId.make("another") },
      }),
    ).toBeUndefined();
  });
});
