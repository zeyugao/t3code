import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Cause from "effect/Cause";
import * as Dialog from "../../components/ui/Dialog";
import { useMessages, msg } from "gt-react-native";
import { useCallback } from "react";

import { removeThreadOutboxMessage } from "../../state/thread-outbox-removal";
import {
  clearComposerDraftContent,
  getComposerDraftSnapshot,
} from "../../state/use-composer-drafts";
import { terminalEnvironment } from "../../state/terminal";
import { useAtomCommand } from "../../state/use-atom-command";
import type { PendingNewTask } from "../../state/use-pending-new-tasks";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  editingQueuedMessageIdsAtom,
  holdEditingQueuedMessage,
  releaseEditingQueuedMessage,
} from "../../state/use-thread-outbox";
import { withThreadDismissal } from "./thread-dismissal";

// A repeated Delete tap would read the first confirmation's hold as an editor's and drop it.
const deletingMessageIds = new Set<string>();

export function usePendingTaskListActions(
  selectThreadRoute: (params: ReactNavigation.RootParamList["Thread"]) => void,
): {
  readonly openPendingTask: (pendingTask: PendingNewTask) => void;
  readonly confirmDeletePendingTask: (pendingTask: PendingNewTask) => void;
} {
  const m = useMessages();
  const closeTerminal = useAtomCommand(terminalEnvironment.close, { reportFailure: false });
  const openPendingTask = useCallback(
    (pendingTask: PendingNewTask) => {
      selectThreadRoute(
        pendingTask.kind === "pending"
          ? {
              environmentId: String(pendingTask.environmentId),
              threadId: String(pendingTask.message.threadId),
            }
          : {
              draft: {
                environmentId: String(pendingTask.environmentId),
                projectId: String(pendingTask.projectId),
                draftId: pendingTask.draftKey,
              },
            },
      );
    },
    [selectThreadRoute],
  );

  const confirmDeletePendingTask = useCallback(
    (pendingTask: PendingNewTask) => {
      if (pendingTask.kind === "draft") {
        const { draftKey, key, title, hasLiveTerminal } = pendingTask;
        const { project } = pendingTask.draft;
        const isCurrent = () => getComposerDraftSnapshot(draftKey).project === project;
        const discardDraft = () => {
          if (!isCurrent()) return false;
          clearComposerDraftContent(draftKey, {
            clearModelSelection: true,
            clearWorkspaceSelection: true,
          });
          return true;
        };
        const discardMessage = m(msg`“${{ title }}” will be removed.`);
        Dialog.alert(
          m(msg("Discard draft?")),
          hasLiveTerminal
            ? [
                discardMessage,
                m(msg("This stops the running process and clears its history.")),
              ].join("\n\n")
            : discardMessage,
          [
            { text: m(msg("Cancel")), style: "cancel" },
            {
              text: m(msg({ context: "verb, discards a draft" })`Discard`),
              style: "destructive",
              onPress: async () => {
                const result = await withThreadDismissal(
                  key,
                  async () => {
                    if (!isCurrent()) return false;
                    if (hasLiveTerminal && project?.terminalThreadId !== undefined) {
                      const closed = await closeTerminal({
                        environmentId: project.environmentId,
                        input: { threadId: project.terminalThreadId, deleteHistory: true },
                      });
                      if (AsyncResult.isFailure(closed)) return closed;
                    }
                    return discardDraft();
                  },
                  (discarded) => discarded === true,
                );
                if (typeof result === "boolean" || !isCurrent()) return;
                const error = errorDisplayMessage(Cause.squash(result.cause), m);
                Dialog.alert(
                  m(msg("Couldn't close terminal")),
                  [error, m(msg("The terminal may still be running."))]
                    .filter(Boolean)
                    .join("\n\n"),
                  [
                    { text: m(msg("Cancel")), style: "cancel" },
                    {
                      text: m(msg("Discard anyway")),
                      style: "destructive",
                      onPress: () => withThreadDismissal(key, async () => discardDraft(), Boolean),
                    },
                  ],
                );
              },
            },
          ],
        );
        return;
      }
      // Hold delivery while the confirmation is open so a reconnect cannot send the task the
      // user is deleting. Keep an editor's hold unless removal succeeds.
      const messageId = pendingTask.message.messageId;
      if (deletingMessageIds.has(messageId)) return;
      deletingMessageIds.add(messageId);
      const heldByEditor = appAtomRegistry.get(editingQueuedMessageIdsAtom)[messageId];
      holdEditingQueuedMessage(messageId);
      const releaseUnlessEditing = () => {
        deletingMessageIds.delete(messageId);
        if (!heldByEditor) releaseEditingQueuedMessage(messageId);
      };
      Dialog.confirm({
        title: m(msg("Delete pending task?")),
        message: m(
          msg`“${{ title: pendingTask.title }}” has not been sent yet and will be removed from the outbox.`,
        ),
        confirmText: m(msg({ context: "verb, deletes a pending task" })`Delete`),
        destructive: true,
        onCancel: releaseUnlessEditing,
        onConfirm: () => {
          // The editor can release the shared hold mid-animation; remove edited tasks at once.
          const remove = () => removeThreadOutboxMessage(pendingTask.message);
          void (
            heldByEditor
              ? remove()
              : withThreadDismissal(pendingTask.key, remove, (removed) => removed)
          )
            .then((removed) => {
              if (!removed) return releaseUnlessEditing();
              deletingMessageIds.delete(messageId);
              releaseEditingQueuedMessage(messageId);
            })
            .catch((error) => {
              releaseUnlessEditing();
              Dialog.alert(
                m(msg("Could not delete pending task")),
                error instanceof Error
                  ? (errorDisplayMessage(error, m) ?? error.message)
                  : m(msg("The pending task could not be removed.")),
              );
            });
        },
      });
    },
    [m, closeTerminal],
  );

  return { openPendingTask, confirmDeletePendingTask };
}
