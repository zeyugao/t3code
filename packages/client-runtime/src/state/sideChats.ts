import { copySorted } from "@t3tools/shared/Array";
import { mFallback, msg, type M } from "gt-i18n";

import { threadRuntimeIsActive, type EnvironmentThreadShell } from "./models.ts";

const SIDE_CHAT_STATUSES = ["approval", "input", "working", "failed", "idle"] as const;
export type SideChatStatus = (typeof SIDE_CHAT_STATUSES)[number];

type SideChatState = Pick<
  EnvironmentThreadShell,
  "hasPendingApprovals" | "hasPendingUserInput" | "pendingSubagentRequest"
> & {
  readonly runtime: Pick<NonNullable<EnvironmentThreadShell["runtime"]>, "status"> | null;
};

export function sideChatStatusOf(chat: SideChatState): SideChatStatus {
  if (chat.hasPendingApprovals || chat.pendingSubagentRequest === "approval") return "approval";
  if (chat.hasPendingUserInput || chat.pendingSubagentRequest) return "input";
  if (threadRuntimeIsActive(chat.runtime)) return "working";
  return chat.runtime?.status === "failed" ? "failed" : "idle";
}

const LABELS = {
  approval: msg("Needs approval"),
  input: msg("Needs input"),
  working: msg("Working"),
  failed: msg("Failed"),
  idle: msg("Idle"),
};

export function sideChatStatusLabel(status: SideChatStatus, resolve: M = mFallback): string {
  return resolve(LABELS[status]);
}

export function sortSideChats(chats: ReadonlyArray<EnvironmentThreadShell>) {
  return copySorted(
    chats,
    (a, b) =>
      SIDE_CHAT_STATUSES.indexOf(sideChatStatusOf(a)) -
        SIDE_CHAT_STATUSES.indexOf(sideChatStatusOf(b)) || b.updatedAt.localeCompare(a.updatedAt),
  );
}

export function resolveSideChatPillSegment(
  chats: ReadonlyArray<SideChatState>,
  resolve: M = mFallback,
) {
  if (chats.length === 0) return null;
  const counts = { approval: 0, input: 0, working: 0, failed: 0, idle: 0 };
  for (const chat of chats) counts[sideChatStatusOf(chat)]++;
  const buckets = SIDE_CHAT_STATUSES.filter((status) => counts[status] > 0).map((status) => ({
    status,
    count: counts[status],
  }));
  return {
    buckets,
    accessibilityLabel: buckets
      .map(({ status, count }) =>
        resolve(msg`${{ status: sideChatStatusLabel(status, resolve) }}, ${{ count }}`),
      )
      .join(", "),
  };
}

export type SideChatPillSegment = NonNullable<ReturnType<typeof resolveSideChatPillSegment>>;
