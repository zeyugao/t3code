import {
  CheckpointId,
  CheckpointScopeId,
  CommandId,
  EnvironmentId,
  MessageId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@t3tools/contracts/chatAttachment";
import {
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2Checkpoint,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import { deriveThreadRewindTargets } from "@t3tools/client-runtime/state/thread-checkpoints";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";
import type { DraftComposerAttachment } from "../lib/composerImages";
import type { ThreadFeedMessage } from "@t3tools/client-runtime/work-log/thread-feed";

const mocks = vi.hoisted(() => ({
  stateAtom: vi.fn(),
  dispatch: vi.fn(),
  readDraft: vi.fn<() => { attachments: DraftComposerAttachment[] }>(),
  undo: vi.fn(async () => {}),
  persist: vi.fn<
    (
      key: string,
      content: { text: string; attachments: DraftComposerAttachment[] },
      options?: {
        onPublished?: (
          before: { attachments: DraftComposerAttachment[] },
          after: { attachments: DraftComposerAttachment[] },
        ) => void;
      },
    ) => Promise<void>
  >(),
}));
vi.mock("./threads", () => ({
  environmentThreadDetails: { stateAtom: mocks.stateAtom },
  threadEnvironment: { revertCheckpoint: Symbol() },
}));
vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand: mocks.dispatch,
  squashAtomCommandFailure: (result: { error: Error }) => result.error,
}));
vi.mock("./session", () => ({ readEnvironmentScope: () => true }));
vi.mock("./assets", () => ({ refreshAssetUrl: async () => "http://fixture.invalid/attachment" }));
vi.mock("./queued-run-edit", () => ({ getQueuedRunEdit: () => null }));
vi.mock("./thread-outbox", async () => ({
  threadOutboxManager: {
    queuedMessagesByThreadKeyAtom: (await import("effect/reactivity")).Atom.make({}),
  },
}));
vi.mock("./use-composer-drafts", () => ({
  getComposerDraftSnapshot: mocks.readDraft,
  mergeComposerDraftContent: mocks.persist,
  scheduleUnusedComposerAttachmentCleanup: () => {},
  undoComposerDraftMerge: mocks.undo,
  waitForComposerDraftsLoaded: async () => {},
}));
vi.mock("../lib/attachmentDownload", () => ({
  downloadAttachmentForPreview: async () => ({ uri: "file:///download/notes.txt", dispose() {} }),
}));
const file = {
  id: "draft-file",
  type: "file",
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 10,
  fileUri: "file:///draft/notes.txt",
} as const satisfies DraftComposerAttachment;
vi.mock("../lib/composerImages", () => ({ createComposerFileAttachment: async () => file }));
vi.mock("../lib/uuid", () => ({ uuidv4: () => "test-command" }));

import { rewindThreadMessage } from "./rewind-thread-message";

function prepareRewind() {
  mocks.readDraft.mockReturnValue({ attachments: [] });
  mocks.undo.mockClear();
  const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
  const providerThreadId = ProviderThreadId.make("provider-thread");
  const providerInstanceId = ProviderInstanceId.make("claudeAgent");
  const messageId = MessageId.make("prompt");
  const runId = RunId.make("run-1");
  const scopeId = CheckpointScopeId.make("scope");
  const now = DateTime.makeUnsafe("2026-09-06T10:00:00.000Z");
  const projection = {
    thread: {
      id: threadRef.threadId,
      activeProviderThreadId: providerThreadId,
      modelSelection: { instanceId: providerInstanceId },
      rollbackFailure: null,
      rollbackUnrestored: null,
    },
    providerThreads: [
      {
        id: providerThreadId,
        providerInstanceId,
        providerSessionId: ProviderSessionId.make("session"),
        firstRunOrdinal: 1,
      },
    ],
    attempts: [],
    providerTurns: [],
    contextHandoffs: [],
    runs: [
      {
        id: runId,
        ordinal: 1,
        userMessageId: messageId,
        activeAttemptId: null,
        checkpointId: null,
        providerThreadId,
        rewindPredecessorOrdinal: null,
        status: "completed" as const,
        startedAt: now,
      },
    ],
    checkpoints: [
      {
        id: CheckpointId.make("baseline"),
        scopeId,
        ordinalWithinScope: 0,
        appRunOrdinal: null,
        status: "missing",
      } as OrchestrationV2Checkpoint,
    ],
    checkpointScopes: [],
  };
  mocks.stateAtom.mockReturnValue(
    Atom.make({ data: Option.some(projection), history: { hasMoreHistory: true } }),
  );
  const message: ThreadFeedMessage = {
    id: messageId,
    role: "user",
    text: "Edit this prompt",
    runId,
    streaming: false,
    attachments: [
      {
        type: "file",
        id: "server-file",
        name: file.name,
        mimeType: file.mimeType,
        sizeBytes: file.sizeBytes,
      },
    ],
    visibility: "local",
    sourceThreadId: threadRef.threadId,
    createdAt: DateTime.formatIso(now),
    updatedAt: DateTime.formatIso(now),
  };
  return () =>
    rewindThreadMessage({
      threadRef,
      message,
      expected: deriveThreadRewindTargets(projection, false)!,
      restoreFiles: false,
      signal: new AbortController().signal,
    });
}

describe("editing a sent prompt", () => {
  it("keeps the prompt and downloaded files in the draft if the rewind response is lost", async () => {
    const rewind = prepareRewind();
    let persisted: { text: string; attachments: DraftComposerAttachment[] } | undefined;
    mocks.persist.mockImplementationOnce(async (_key, content) => {
      persisted = content;
    });
    mocks.dispatch.mockRejectedValueOnce(new Error("The connection closed after dispatch"));

    await expect(rewind()).rejects.toThrow("The connection closed after dispatch");
    const { id: _randomId, ...fileContent } = file;
    expect(persisted).toMatchObject({ text: "Edit this prompt", attachments: [fileContent] });
    expect(mocks.undo).not.toHaveBeenCalled();
  });

  it("can retry the same prompt after its file filled the last draft slot", async () => {
    const rewind = prepareRewind();
    const attachments: DraftComposerAttachment[] = Array.from(
      { length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS - 1 },
      (_, index) => ({ ...file, id: `existing-${index}` }),
    );
    mocks.readDraft.mockReturnValue({ attachments });
    mocks.persist.mockImplementationOnce(async (_key, content) => {
      attachments.push(...content.attachments);
    });
    mocks.persist.mockResolvedValueOnce(undefined);
    mocks.dispatch.mockRejectedValueOnce(new Error("First request failed"));
    mocks.dispatch.mockRejectedValueOnce(new Error("Retry reached the server"));

    await expect(rewind()).rejects.toThrow("First request failed");
    expect(attachments).toHaveLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS);
    await expect(rewind()).rejects.toThrow("Retry reached the server");
    expect(mocks.persist.mock.calls.at(-1)?.[1].attachments).toEqual([attachments.at(-1)]);
  });

  it.each([
    new OrchestrationV2DispatchCommandError({
      commandId: CommandId.make("test-command"),
      commandType: "checkpoint.rollback",
      message: "Checkpoint is stale",
    }),
    new EnvironmentRpcUnavailableError({
      environmentId: EnvironmentId.make("env"),
      message: "Not connected",
    }),
  ])(
    "undoes the draft merge if the rewind could not be sent or was rejected: $message",
    async (error) => {
      const rewind = prepareRewind();
      const before = { attachments: [file] };
      mocks.readDraft.mockReturnValue(before);
      mocks.persist.mockImplementationOnce(async (_key, content, options) => {
        await Promise.resolve();
        const after = { attachments: [...before.attachments, ...content.attachments] };
        mocks.readDraft.mockReturnValue(after);
        options?.onPublished?.(before, after);
      });
      mocks.undo.mockImplementationOnce(async () => {
        mocks.readDraft.mockReturnValue(before);
      });
      mocks.dispatch.mockResolvedValueOnce({
        _tag: "Failure",
        error,
      });
      await expect(rewind()).rejects.toThrow(error.message);
      expect(mocks.undo).toHaveBeenCalledExactlyOnceWith("env:thread", before, {
        attachments: [file, expect.objectContaining({ name: file.name })],
      });
    },
  );

  it("does not dispatch the rewind if the draft cannot be saved", async () => {
    const rewind = prepareRewind();
    mocks.dispatch.mockClear();
    mocks.persist.mockRejectedValueOnce(new Error("Could not save the draft"));

    await expect(rewind()).rejects.toThrow("Could not save the draft");
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });
});
