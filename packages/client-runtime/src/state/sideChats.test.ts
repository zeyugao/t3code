import { describe, expect, it } from "vite-plus/test";

import { resolveSideChatPillSegment, sideChatStatusOf } from "./sideChats.ts";

type SideChatState = Parameters<typeof sideChatStatusOf>[0];
const chat = (overrides: Partial<SideChatState> = {}): SideChatState => ({
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingSubagentRequest: null,
  runtime: null,
  ...overrides,
});

describe("side chat pill", () => {
  it("counts each chat once in priority order, skips empty buckets and includes idle chats", () => {
    expect(
      resolveSideChatPillSegment([
        chat(),
        chat({ runtime: { status: "running" }, pendingSubagentRequest: "user_input" }),
        chat({ hasPendingApprovals: true, hasPendingUserInput: true }),
        chat({ runtime: { status: "failed" }, pendingSubagentRequest: "approval" }),
        chat({ runtime: { status: "running" } }),
      ]),
    ).toEqual({
      buckets: [
        { status: "approval", count: 2 },
        { status: "input", count: 1 },
        { status: "working", count: 1 },
        { status: "idle", count: 1 },
      ],
      accessibilityLabel: "Needs approval, 2, Needs input, 1, Working, 1, Idle, 1",
    });
  });

  it("shows a failed chat and hides the segment when the list is empty", () => {
    expect(resolveSideChatPillSegment([chat({ runtime: { status: "failed" } })])).toEqual({
      buckets: [{ status: "failed", count: 1 }],
      accessibilityLabel: "Failed, 1",
    });
    expect(resolveSideChatPillSegment([])).toBeNull();
  });
});
