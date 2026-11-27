import {
  AuthOrchestrationOperateScope,
  EnvironmentAuthorizationError,
} from "@t3tools/contracts/auth";
import { CommandId } from "@t3tools/contracts/baseSchemas";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";
import {
  deriveThreadRewindTargets,
  rewindCheckpointTurnCount,
  waitForRevertedMessage,
} from "@t3tools/client-runtime/state/thread-checkpoints";
import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  stripAttachmentOnlyBootstrapPrompt,
  toComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-react-native";

import { getMessages } from "gt-react-native";
import { downloadAttachmentForPreview } from "../lib/attachmentDownload";
import { reidentifyComposerContext, uploadedComposerContext } from "../lib/composerContext";
import { createComposerFileAttachment, type DraftComposerAttachment } from "../lib/composerImages";
import { scopedThreadKey } from "../lib/scopedEntities";
import type { ThreadFeedMessage } from "@t3tools/client-runtime/work-log/thread-feed";
import { uuidv4 } from "../lib/uuid";
import { refreshAssetUrl } from "./assets";
import { appAtomRegistry } from "./atom-registry";
import { getQueuedRunEdit } from "./queued-run-edit";
import { readEnvironmentScope } from "./session";
import { threadOutboxManager } from "./thread-outbox";
import { environmentThreadDetails, threadEnvironment } from "./threads";
import {
  getComposerDraftSnapshot,
  mergeComposerDraftContent,
  scheduleUnusedComposerAttachmentCleanup,
  undoComposerDraftMerge,
  waitForComposerDraftsLoaded,
} from "./use-composer-drafts";

const isDispatchRejection = Schema.is(OrchestrationV2DispatchCommandError);
const isAuthorizationRejection = Schema.is(EnvironmentAuthorizationError);
const isRpcUnavailable = Schema.is(EnvironmentRpcUnavailableError);

export const rewindingThreadAtom = Atom.family((threadKey: string) =>
  Atom.make(false).pipe(Atom.withLabel(`rewinding-thread:${threadKey}`)),
);

export async function rewindThreadMessage(input: {
  readonly threadRef: ScopedThreadRef;
  readonly message: ThreadFeedMessage;
  readonly expected: NonNullable<ReturnType<typeof deriveThreadRewindTargets>>;
  readonly restoreFiles: boolean;
  readonly signal: AbortSignal;
}): Promise<ReadonlyArray<string> | null> {
  const m = await getMessages();
  const { threadRef, message, expected, signal } = input;
  const { environmentId, threadId } = threadRef;
  const draftKey = scopedThreadKey(environmentId, threadId);
  const pending = rewindingThreadAtom(draftKey);
  if (signal.aborted || appAtomRegistry.get(pending)) return null;
  const checkpoint = expected.byMessageId.get(message.id);
  if (!checkpoint) return null;
  const detail = environmentThreadDetails.stateAtom(threadRef);
  const checkCurrent = () => {
    const state = appAtomRegistry.get(detail);
    const projection = Option.getOrNull(state.data);
    const current =
      projection && deriveThreadRewindTargets(projection, state.history.hasMoreHistory);
    if (
      signal.aborted ||
      !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) ||
      !current ||
      current.latestRunId !== expected.latestRunId ||
      current.providerThreadId !== expected.providerThreadId ||
      current.byMessageId.get(message.id)?.id !== checkpoint.id ||
      getQueuedRunEdit(draftKey) !== null ||
      (appAtomRegistry.get(threadOutboxManager.queuedMessagesByThreadKeyAtom)[draftKey]?.length ??
        0) > 0
    ) {
      throw new Error(m(msg("The thread has changed. Select a message to rewind again.")));
    }
  };
  const restoredId = (kind: "file" | "context", sourceId: string) =>
    toComposerContextId(JSON.stringify(["rewind", message.id, kind, sourceId]));
  const wanted = message.attachments.map((source) => ({
    source,
    id: restoredId("file", source.id),
  }));
  const copied = new Map<string, DraftComposerAttachment>();
  let undoRestore: (() => Promise<void>) | undefined;
  let retainRestore = false;
  appAtomRegistry.set(pending, true);
  const releasePending = appAtomRegistry.mount(pending);
  try {
    checkCurrent();
    await waitForComposerDraftsLoaded();
    const checkCapacity = () => {
      const current = new Map(
        getComposerDraftSnapshot(draftKey).attachments.map((file) => [file.id, file]),
      );
      const needed = new Set([...current.keys(), ...wanted.map((file) => file.id)]);
      if (needed.size > PROVIDER_SEND_TURN_MAX_ATTACHMENTS) {
        throw new Error(
          m(msg("Make room for this message's attachments in the composer before rewinding.")),
        );
      }
      return current;
    };
    const existing = checkCapacity();
    for (const { source: attachment, id } of wanted) {
      if (signal.aborted) return null;
      if (existing.has(id) || copied.has(id)) continue;
      if (attachment.type !== "image" && attachment.type !== "file") {
        throw new Error(m(msg("This message has an attachment that cannot be restored.")));
      }
      const url = await refreshAssetUrl(
        environmentId,
        {
          _tag: "attachment",
          attachmentId: attachment.id,
          fileName: attachment.name,
          mimeType: attachment.mimeType,
        },
        signal,
      );
      if (url === null) throw new Error(m(msg("The attachment is unavailable.")));
      const temporary = await downloadAttachmentForPreview({ url, attachment, signal });
      if (!temporary) return null;
      try {
        const { source: _source, ...file } = await createComposerFileAttachment({
          uri: temporary.uri,
          name: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
          maxBytes:
            attachment.type === "image"
              ? PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
              : PROVIDER_SEND_TURN_MAX_FILE_BYTES,
        });
        const source = "source" in attachment ? attachment.source : undefined;
        copied.set(
          id,
          attachment.type === "image"
            ? {
                ...file,
                id,
                type: "image",
                previewUri: file.fileUri,
                ...(source && "kind" in source ? { source } : {}),
              }
            : { ...file, id, ...(source && "_tag" in source ? { source } : {}) },
        );
      } finally {
        temporary.dispose();
      }
    }
    checkCurrent();
    const current = checkCapacity();
    const attachments = wanted.map(({ id }) => {
      const file = current.get(id) ?? copied.get(id);
      if (!file)
        throw new Error(m(msg("The thread has changed. Select a message to rewind again.")));
      return file;
    });
    const context = uploadedComposerContext(message.context, message.attachments, attachments);
    const restored = reidentifyComposerContext(
      stripAttachmentOnlyBootstrapPrompt(message.text),
      context?.records ?? [],
      (sourceId) => restoredId("context", sourceId),
    );
    // The server can commit the rewind even if this client never sees its result.
    await mergeComposerDraftContent(
      draftKey,
      { ...restored, attachments },
      {
        restoreAttachments: true,
        onPublished(before, after) {
          undoRestore = () => undoComposerDraftMerge(draftKey, before, after);
        },
      },
    );
    const commandId = CommandId.make(uuidv4());
    return await waitForRevertedMessage(
      appAtomRegistry,
      detail,
      rewindCheckpointTurnCount(checkpoint),
      commandId,
      async () => {
        checkCurrent();
        retainRestore = true;
        const result = await runAtomCommand(
          appAtomRegistry,
          threadEnvironment.revertCheckpoint,
          {
            environmentId,
            input: {
              commandId,
              threadId,
              checkpointId: checkpoint.id,
              scopeId: checkpoint.scopeId,
              restoreFiles: input.restoreFiles,
            },
          },
          { reportFailure: false },
        );
        if (result._tag === "Failure") {
          const error = squashAtomCommandFailure(result);
          if (
            isRpcUnavailable(error) ||
            isAuthorizationRejection(error) ||
            (isDispatchRejection(error) && error.commandId === commandId)
          ) {
            retainRestore = false;
          }
          throw error;
        }
      },
      m,
    );
  } finally {
    try {
      if (!retainRestore) await undoRestore?.();
    } finally {
      scheduleUnusedComposerAttachmentCleanup([...copied.values()]);
      appAtomRegistry.set(pending, false);
      releasePending();
    }
  }
}
