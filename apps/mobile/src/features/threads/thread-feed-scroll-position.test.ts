import { MessageId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  captureThreadFeedReadingPosition,
  createThreadFeedReadingPositions,
  promptAtThreadFeedPosition,
  resolveThreadFeedOpening,
  resolveThreadFeedSubmissionAnchor,
  resolveThreadWorkGroupInitialScroll,
} from "./thread-feed-scroll-position";

describe("tool-group scroll restoration", () => {
  const position = {
    rowId: "read-output",
    offsetWithinRow: 80,
    scrollOffset: 600,
  };

  it("restores the visible row and its detail offset rather than stale absolute pixels", () => {
    const before = [{ id: "first" }, { id: "read-output" }, { id: "last" }];
    const after = [{ id: "older" }, ...before];
    expect(resolveThreadWorkGroupInitialScroll(before, position)).toEqual({
      index: 1,
      viewOffset: -80,
    });
    expect(resolveThreadWorkGroupInitialScroll(after, position)).toEqual({
      index: 2,
      viewOffset: -80,
    });
  });
});

describe("thread reading positions", () => {
  const message = (n: number, role: "user" | "assistant" = "user", text = "") => ({
    type: "message" as const,
    id: `item-${n}`,
    message: { id: MessageId.make(`message-${n}`), role, text, attachments: [] },
  });
  const rows = [message(11), message(12), message(13)];
  const input = {
    position: captureThreadFeedReadingPosition(rows, 1, 42)!,
    rows,
    presentation: "ready" as const,
    nativeTopInset: 0,
    hasMoreHistory: true,
    historyLoading: false,
    historyFailed: false,
    workHistoryFailed: false,
    messageJumpPending: false,
  };

  it("opens the prompt list at the prompt above the current reply or work row", () => {
    const feed = [
      message(10, "assistant"),
      message(11),
      { id: "tool-output", type: "activity-group" as const },
      message(12, "assistant"),
      message(13),
    ];
    expect(promptAtThreadFeedPosition(feed, 2, 3)).toBe("message-11");
    expect(promptAtThreadFeedPosition(feed, 0, 3)).toBe("message-11");
    expect(promptAtThreadFeedPosition(feed, 3, 4)).toBe("message-13");
    expect(promptAtThreadFeedPosition(feed, 0, 0)).toBeNull();
  });

  it("ignores a compaction prompt and a later prompt covered by the composer", () => {
    const feed = [
      message(11),
      message(12, "user", "/compact"),
      message(13, "assistant"),
      message(14),
    ];
    const viewport = { top: 200, bottom: 300, positionAtIndex: (index: number) => index * 100 };
    expect(promptAtThreadFeedPosition(feed, 1, 3, viewport)).toBe("message-11");
    expect(promptAtThreadFeedPosition(feed, 1, 3, { ...viewport, bottom: 301 })).toBe("message-14");
  });

  it("restores the saved position independently for each thread and follows the end when left there", () => {
    const memory = createThreadFeedReadingPositions();
    memory.remember("environment-a:thread-1", input.position);
    memory.remember("environment-b:thread-1", captureThreadFeedReadingPosition(rows, 2, 14)!);
    const open = (key: string) =>
      resolveThreadFeedOpening({ ...input, position: memory.read(key) });
    expect(open("environment-a:thread-1")).toMatchObject({
      kind: "row",
      index: 1,
      viewOffset: -42,
    });
    expect(open("environment-b:thread-1")).toMatchObject({
      kind: "row",
      index: 2,
      viewOffset: -14,
    });
    memory.remember("environment-a:thread-1", null);
    expect(open("environment-a:thread-1")).toEqual({ kind: "end" });
    expect(open("environment-b:thread-1").kind).toBe("row");
    expect(resolveThreadFeedOpening({ ...input, nativeTopInset: 120 })).toMatchObject({
      kind: "row",
      index: 1,
      viewOffset: -162,
    });
  });

  it("pages to the message id, not the timeline item id, and yields to an explicit jump", () => {
    const paged = { ...input, rows: [message(20)] };
    expect(resolveThreadFeedOpening({ ...paged, presentation: "loading" })).toEqual({
      kind: "loading",
    });
    expect(resolveThreadFeedOpening(paged)).toEqual({ kind: "history", messageId: "message-12" });
    expect(resolveThreadFeedOpening({ ...paged, hasMoreHistory: false })).toEqual({ kind: "end" });
    expect(resolveThreadFeedOpening({ ...paged, historyFailed: true })).toEqual({ kind: "end" });
    expect(resolveThreadFeedOpening({ ...paged, messageJumpPending: true })).toEqual({
      kind: "end",
    });
    expect(resolveThreadFeedOpening({ ...paged, presentation: "unavailable" })).toEqual({
      kind: "end",
    });
    expect(resolveThreadFeedOpening({ ...input, rows: [message(11), message(13)] })).toMatchObject({
      kind: "row",
      rowId: "item-11",
      viewOffset: 0,
    });
  });

  it("loads the expanded work block before restoring a work row omitted from the snapshot", () => {
    const fold = { type: "run-fold", id: "run-fold:11", expanded: true } as const;
    const work = { type: "activity-group", id: "work:11" } as const;
    const full = [message(11), fold, message(111, "assistant"), work, message(12)];
    const position = captureThreadFeedReadingPosition(full, 3, 35);
    const evicted = { ...input, position, rows: [message(12)] };
    expect(resolveThreadFeedOpening(evicted)).toEqual({ kind: "history", messageId: "message-11" });

    const paged = {
      ...evicted,
      rows: [message(11), { ...fold, deferredWorkItemIds: ["work-item-1"] }, message(12)],
    };
    expect(resolveThreadFeedOpening(paged)).toEqual({
      kind: "work",
      rowId: fold.id,
      anchorIds: ["work-item-1"],
    });
    expect(resolveThreadFeedOpening({ ...paged, workHistoryFailed: true })).toMatchObject({
      kind: "row",
      rowId: fold.id,
      viewOffset: 0,
    });
    expect(resolveThreadFeedOpening({ ...paged, rows: full })).toMatchObject({
      kind: "row",
      rowId: work.id,
      viewOffset: -35,
    });
  });
});

describe("resolveThreadFeedSubmissionAnchor", () => {
  it("keeps an offline first message at the end", () => {
    expect(
      resolveThreadFeedSubmissionAnchor({
        currentAnchorMessageId: null,
        submittedMessageId: "offline-first",
        hasStartedTurn: false,
        hasUserMessage: false,
        queuedMessageCount: 0,
        deliveryDeferred: true,
      }),
    ).toBeNull();
  });

  it("anchors the first user message in a thread", () => {
    expect(
      resolveThreadFeedSubmissionAnchor({
        currentAnchorMessageId: null,
        submittedMessageId: "first-message",
        hasStartedTurn: false,
        hasUserMessage: false,
        deliveryDeferred: false,
        queuedMessageCount: 0,
      }),
    ).toBe("first-message");
  });

  it("preserves the first-message anchor when another message is queued", () => {
    expect(
      resolveThreadFeedSubmissionAnchor({
        currentAnchorMessageId: "first-message",
        submittedMessageId: "second-message",
        hasStartedTurn: false,
        hasUserMessage: false,
        deliveryDeferred: false,
        queuedMessageCount: 1,
      }),
    ).toBe("first-message");
  });

  it("keeps the first message's anchor, not the follow-up's, after a user message appears", () => {
    const followUp = {
      submittedMessageId: "second-message",
      hasStartedTurn: true,
      hasUserMessage: true,
      deliveryDeferred: false,
      queuedMessageCount: 0,
    };
    expect(
      resolveThreadFeedSubmissionAnchor({ ...followUp, currentAnchorMessageId: "first-message" }),
    ).toBe("first-message");
    expect(
      resolveThreadFeedSubmissionAnchor({ ...followUp, currentAnchorMessageId: null }),
    ).toBeNull();
  });

  // regression: #7897 stop pushing follow-up messages to the top
  it("does not anchor a thread that has already started a turn", () => {
    expect(
      resolveThreadFeedSubmissionAnchor({
        currentAnchorMessageId: null,
        submittedMessageId: "second-message",
        hasStartedTurn: true,
        hasUserMessage: false,
        deliveryDeferred: false,
        queuedMessageCount: 0,
      }),
    ).toBeNull();
  });
});
