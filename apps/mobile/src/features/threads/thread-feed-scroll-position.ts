import type { LegendListRef } from "@legendapp/list/react-native";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import { isCompactionCommandMessage } from "@t3tools/contracts/orchestrationV2";
import type { ThreadFeedMessage } from "@t3tools/client-runtime/work-log/thread-feed";
import type { ThreadFeedRow } from "./pending-thread-feed";
import type { ThreadContentPresentation } from "./threadContentPresentation";

export interface ThreadWorkGroupScrollPosition {
  readonly rowId: string;
  readonly offsetWithinRow: number;
  readonly scrollOffset: number;
}

export function resolveThreadWorkGroupInitialScroll(
  rows: ReadonlyArray<{ readonly id: string }>,
  position: Pick<ThreadWorkGroupScrollPosition, "rowId" | "offsetWithinRow"> | undefined,
) {
  const index = position ? rows.findIndex((row) => row.id === position.rowId) : -1;
  return index >= 0 && position ? { index, viewOffset: -position.offsetWithinRow } : undefined;
}

export interface ThreadFeedReadingPosition {
  readonly rowId: string;
  readonly offsetWithinRow: number;
  readonly historyMessageId?: MessageId;
  readonly fallbackRowId?: string;
}

type ReadingRow = { readonly id: string } & (
  | {
      readonly type: "message";
      readonly message: { readonly id: MessageId; readonly role: "user" | "assistant" };
    }
  | {
      readonly type: "run-fold";
      readonly expanded: boolean;
      readonly deferredWorkItemIds?: ReadonlyArray<string>;
    }
  | { readonly type: Exclude<ThreadFeedRow["type"], "message" | "run-fold"> }
);

type PromptRow =
  | {
      readonly type: "message";
      readonly message: Pick<ThreadFeedMessage, "id" | "role" | "text" | "attachments">;
    }
  | { readonly type: Exclude<ThreadFeedRow["type"], "message"> };

function navigablePromptId(row: PromptRow): MessageId | null {
  return row.type === "message" &&
    row.message.role === "user" &&
    !isCompactionCommandMessage(row.message)
    ? row.message.id
    : null;
}

export function promptAtThreadFeedPosition(
  rows: ReadonlyArray<PromptRow>,
  start: number,
  end: number,
  viewport?: {
    readonly top: number;
    readonly bottom: number;
    readonly positionAtIndex: (index: number) => number;
  },
): MessageId | null {
  if (viewport) {
    while (start < end && viewport.positionAtIndex(start + 1) <= viewport.top) start++;
  }
  for (let i = Math.max(0, start); i <= Math.min(end, rows.length - 1); i++) {
    if (viewport && viewport.positionAtIndex(i) >= viewport.bottom) break;
    const id = navigablePromptId(rows[i]!);
    if (id !== null) return id;
  }
  for (let i = Math.min(start - 1, rows.length - 1); i >= 0; i--) {
    const id = navigablePromptId(rows[i]!);
    if (id !== null) return id;
  }
  return null;
}

export function captureThreadFeedReadingPosition(
  rows: ReadonlyArray<ReadingRow>,
  index: number,
  offsetWithinRow: number,
): ThreadFeedReadingPosition | undefined {
  const row = rows[index];
  if (!row) return undefined;
  const workRow =
    row.type === "activity-group" || row.type === "work-toggle" || row.type === "viewed-images";
  let historyMessageId = row.type === "message" ? row.message.id : undefined;
  let fallbackRowId: string | undefined;
  let nearestMessage: Extract<ReadingRow, { type: "message" }> | undefined;
  for (let i = index - 1; i >= 0; i--) {
    const earlier = rows[i]!;
    if (earlier.type === "message") {
      nearestMessage ??= earlier;
      if (!workRow || fallbackRowId !== undefined || earlier.message.role === "user") {
        historyMessageId ??= earlier.message.id;
        break;
      }
    }
    if (workRow && earlier.type === "run-fold" && earlier.expanded) {
      fallbackRowId ??= earlier.id;
    }
  }
  historyMessageId ??= nearestMessage?.message.id;
  fallbackRowId ??= nearestMessage?.id;
  return {
    rowId: row.id,
    offsetWithinRow,
    ...(historyMessageId === undefined ? {} : { historyMessageId }),
    ...(fallbackRowId === undefined ? {} : { fallbackRowId }),
  };
}

export function createThreadFeedReadingPositions<Position extends ThreadFeedReadingPosition>() {
  const positions = new Map<string, Position>();
  return {
    read: (threadKey: string) => positions.get(threadKey),
    remember(threadKey: string, position: Position | null) {
      positions.delete(threadKey);
      if (position === null) return;
      positions.set(threadKey, position);
      if (positions.size > 100) {
        const oldest = positions.keys().next().value;
        if (oldest !== undefined) positions.delete(oldest);
      }
    },
  };
}

export function resolveThreadFeedOpening(input: {
  readonly position: ThreadFeedReadingPosition | undefined;
  readonly rows: ReadonlyArray<ReadingRow>;
  readonly presentation: ThreadContentPresentation["kind"];
  readonly nativeTopInset: number;
  readonly hasMoreHistory: boolean;
  readonly historyLoading: boolean;
  readonly historyFailed: boolean;
  readonly workHistoryFailed: boolean;
  readonly messageJumpPending: boolean;
}) {
  const { position, rows } = input;
  if (!position || input.messageJumpPending || input.presentation === "unavailable") {
    return { kind: "end" } as const;
  }
  if (input.presentation === "loading") return { kind: "loading" } as const;
  // LegendList aligns index scrolls below the native inset, but captures against the whole viewport.
  const atRow = (index: number, offsetWithinRow: number) => ({
    kind: "row" as const,
    index,
    rowId: rows[index]!.id,
    offsetWithinRow,
    viewOffset: 0 - offsetWithinRow - input.nativeTopInset,
  });
  const index = rows.findIndex((row) => row.id === position.rowId);
  if (index >= 0) return atRow(index, position.offsetWithinRow);
  if (input.historyLoading) return { kind: "loading" } as const;
  const fallbackIndex = rows.findIndex((row) => row.id === position.fallbackRowId);
  if (fallbackIndex >= 0) {
    const fallback = rows[fallbackIndex]!;
    if (
      fallback.type === "run-fold" &&
      fallback.expanded &&
      fallback.deferredWorkItemIds?.length &&
      !input.workHistoryFailed
    ) {
      return { kind: "work", rowId: fallback.id, anchorIds: fallback.deferredWorkItemIds } as const;
    }
    return atRow(fallbackIndex, 0);
  }
  if (position.historyMessageId !== undefined) {
    const messageIndex = rows.findIndex(
      (row) => row.type === "message" && row.message.id === position.historyMessageId,
    );
    if (messageIndex >= 0) return atRow(messageIndex, 0);
  }
  if (input.hasMoreHistory && !input.historyFailed) {
    return { kind: "history", messageId: position.historyMessageId } as const;
  }
  return { kind: "end" } as const;
}

export function resolveThreadFeedSubmissionAnchor<AnchorId>(input: {
  readonly currentAnchorMessageId: AnchorId | null;
  readonly submittedMessageId: AnchorId;
  readonly hasStartedTurn: boolean;
  readonly hasUserMessage: boolean;
  readonly queuedMessageCount: number;
  readonly deliveryDeferred: boolean;
}): AnchorId | null {
  // Keeping the first message's anchor holds a short thread in place; a follow-up never anchors.
  if (input.currentAnchorMessageId !== null) {
    return input.currentAnchorMessageId;
  }

  if (input.deliveryDeferred || input.hasStartedTurn || input.hasUserMessage) {
    return null;
  }

  return input.queuedMessageCount > 0 ? null : input.submittedMessageId;
}

export interface ThreadFeedReflowAnchor {
  readonly key: string;
  /** How far into the row the reading line falls, as a fraction of its height. */
  readonly ratio: number;
  readonly size: number;
}

/** The visible row under the reading line (in item positions) and the line's place in it. */
export function resolveThreadFeedReflowAnchor(
  rows: ReadonlyArray<{ readonly id: string }>,
  state: Pick<
    ReturnType<LegendListRef["getState"]>,
    "start" | "end" | "positionAtIndex" | "sizeAtIndex"
  >,
  readingLine: number,
): ThreadFeedReflowAnchor | undefined {
  for (let index = state.start; index <= state.end; index++) {
    const row = rows[index];
    const position = state.positionAtIndex(index);
    const size = state.sizeAtIndex(index);
    if (!row || position === undefined || !size) continue;
    if (readingLine >= position && readingLine < position + size) {
      return { key: row.id, ratio: (readingLine - position) / size, size };
    }
  }
  return undefined;
}
