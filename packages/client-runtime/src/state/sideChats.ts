import { copySorted } from "@t3tools/shared/Array";
import { mFallback, msg, type M } from "gt-i18n";

import { threadRuntimeIsActive, type EnvironmentThreadShell } from "./models.ts";
import { hasUnseenRunFailure } from "./threadSettled.ts";
import { hasUnseenCompletion } from "./threadStatus.ts";

const SIDE_CHAT_STATUSES = ["approval", "input", "failed", "completed", "working", "idle"] as const;
export type SideChatStatus = (typeof SIDE_CHAT_STATUSES)[number];

type SideChatState = Pick<
  EnvironmentThreadShell,
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "latestRun"
  | "lastVisitedAt"
> & {
  readonly runtime: Pick<NonNullable<EnvironmentThreadShell["runtime"]>, "status"> | null;
};

export function sideChatStatusOf(chat: SideChatState): SideChatStatus {
  if (chat.hasPendingApprovals || chat.pendingSubagentRequest === "approval") return "approval";
  if (chat.hasPendingUserInput || chat.pendingSubagentRequest) return "input";
  if (threadRuntimeIsActive(chat.runtime)) return "working";
  if (chat.latestRun?.status === "failed") return hasUnseenRunFailure(chat) ? "failed" : "idle";
  if (chat.runtime?.status === "failed") return "failed";
  return hasUnseenCompletion(chat) ? "completed" : "idle";
}

const LABELS = {
  approval: msg("Needs approval"),
  input: msg("Needs input"),
  working: msg("Working"),
  failed: msg("Failed"),
  completed: msg("Done"),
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

export function sideChatStatusSummary(chats: ReadonlyArray<SideChatState>, resolve: M = mFallback) {
  if (chats.length === 0) return null;
  const counts = { approval: 0, input: 0, failed: 0, completed: 0, working: 0, idle: 0 };
  for (const chat of chats) counts[sideChatStatusOf(chat)]++;
  const subtitle = SIDE_CHAT_STATUSES.filter((status) => counts[status] > 0)
    .map((status) => {
      const label = sideChatStatusLabel(status, resolve);
      return chats.length === 1
        ? label
        : resolve(msg`${{ status: label }}, ${{ count: counts[status] }}`);
    })
    .join(" · ");
  return {
    subtitle,
    hasBadge: counts.approval + counts.input + counts.failed + counts.completed > 0,
  };
}
