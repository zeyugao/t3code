import { describe, expect, it } from "vite-plus/test";

import { sideChatStatusSummary, sideChatStatusOf } from "./sideChats.ts";

type SideChatState = Parameters<typeof sideChatStatusOf>[0];
const chat = (overrides: Partial<SideChatState> = {}): SideChatState => ({
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  pendingSubagentRequest: null,
  runtime: null,
  latestRun: null,
  ...overrides,
});

describe("side chat status summary", () => {
  it("counts each chat once in priority order, skips empty buckets and includes idle chats", () => {
    expect(
      sideChatStatusSummary([
        chat(),
        chat({ runtime: { status: "running" }, pendingSubagentRequest: "user_input" }),
        chat({ hasPendingApprovals: true, hasPendingUserInput: true }),
        chat({ runtime: { status: "failed" }, pendingSubagentRequest: "approval" }),
        chat({ runtime: { status: "running" } }),
      ]),
    ).toEqual({
      subtitle: "Needs approval, 2 · Needs input, 1 · Working, 1 · Idle, 1",
      hasBadge: true,
    });
  });

  it("includes failed chats and omits the summary when there are no side chats", () => {
    expect(sideChatStatusSummary([chat({ runtime: { status: "failed" } })])).toEqual({
      subtitle: "Failed",
      hasBadge: true,
    });
    expect(sideChatStatusSummary([])).toBeNull();
  });

  it("keeps the badge while a running chat needs input and clears it when work resumes", () => {
    const running = chat({ runtime: { status: "running" } });
    expect(sideChatStatusSummary([{ ...running, hasPendingUserInput: true }])).toEqual({
      subtitle: "Needs input",
      hasBadge: true,
    });
    expect(sideChatStatusSummary([running, chat()])?.hasBadge).toBe(false);
  });
});
