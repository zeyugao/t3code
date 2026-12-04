import {
  fileChangeErrorMessage,
  turnItemDetailRevision,
} from "@t3tools/client-runtime/work-log/item-detail";
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/models";
import { useMemo } from "react";
import { msg, useGT, useMessages } from "gt-react-native";

import { peerLinkEnvironment } from "../../state/peerLinks";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useQuietVisibleTurnItemsValue } from "../../state/use-thread-detail";
import type { ReviewSectionItem } from "./reviewModel";
import { reviewToolCallDiff } from "./reviewToolCallDiff";

export interface ToolCallReviewTarget {
  readonly itemId: TurnItemId;
  readonly revision: string;
  readonly cwd: string | null;
  readonly linkedEnvironmentId?: EnvironmentId;
}

export function useReviewToolCall(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  target: ToolCallReviewTarget | undefined,
  connected: boolean,
) {
  const gt = useGT();
  const messages = useMessages();
  const local = target !== undefined && target.linkedEnvironmentId === undefined;
  const itemId = target?.itemId;
  const selectRevision = useMemo(
    () => (rows: ReadonlyArray<ThreadStructureVisibleTurnItem>) => {
      const row = rows.find(
        ({ sourceThreadId, sourceItemId }) =>
          sourceThreadId === threadId && sourceItemId === itemId,
      );
      return row?.item.type === "file_change" ? turnItemDetailRevision(row.item) : null;
    },
    [itemId, threadId],
  );
  const revision = useQuietVisibleTurnItemsValue(
    local ? { environmentId, threadId } : null,
    selectRevision,
  );
  const input = target
    ? {
        threadId,
        itemId: target.itemId,
        revision: revision ?? target.revision,
      }
    : null;
  const detail = useEnvironmentQuery(
    input === null || !connected
      ? null
      : target?.linkedEnvironmentId === undefined
        ? orchestrationEnvironment.turnItem({ environmentId, input })
        : peerLinkEnvironment.threadItem({
            environmentId,
            input: { ...input, environmentId: target.linkedEnvironmentId },
          }),
  );
  const item = detail.data?.item;
  const fileChangeError = item?.type === "file_change" ? fileChangeErrorMessage(item) : undefined;
  const fileChangeFailed =
    item?.type === "file_change" && (item.status === "failed" || item.errorMessage !== undefined);
  const diff =
    item?.type === "file_change" && !fileChangeFailed
      ? reviewToolCallDiff(item, target?.cwd ?? undefined, messages)
      : null;
  const isLoading = detail.error === null && !detail.isSuccess && (connected || detail.isPending);
  const section: ReviewSectionItem | null = target
    ? {
        id: JSON.stringify([
          "tool-call",
          target.linkedEnvironmentId ?? environmentId,
          threadId,
          target.itemId,
        ]),
        kind: "tool-call",
        title: messages(msg("Tool call")),
        subtitle: null,
        diff: diff?.patch ?? null,
        truncated: diff?.truncated ?? false,
        isLoading,
      }
    : null;
  return {
    section,
    error: detail.error ?? fileChangeError ?? (fileChangeFailed ? gt`File edit failed` : null),
    isLoading,
    canRetry: detail.error !== null,
    content: diff?.content ?? [],
    refresh: async () => detail.refresh(),
  };
}
