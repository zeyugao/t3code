import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { appendComposerFileLink } from "@t3tools/shared/composerTrigger";
import * as Haptics from "expo-haptics";

import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import {
  getQueuedRunEdit,
  isQueuedRunEditSaving,
  queuedEditDraftKey,
} from "../../state/queued-run-edit";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { getComposerDraftSnapshot, setComposerDraftText } from "../../state/use-composer-drafts";
import { resolveWorkspaceFilePath, resolveWorkspaceRelativeFilePath } from "./filePath";

export interface FileListActions {
  readonly copyPath: (path: string) => void;
  readonly addToChat?: (path: string) => void;
}

export function useFileListActions(
  environmentId: EnvironmentId | null,
  cwd: string | null,
  draftKey: string | null,
  workspaceRoot = cwd,
): FileListActions | undefined {
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  if (cwd === null) return undefined;

  const resolve = (path: string) => {
    const absolute = resolveWorkspaceFilePath(cwd, path);
    return {
      absolute,
      path: resolveWorkspaceRelativeFilePath(workspaceRoot, absolute) ?? absolute,
    };
  };

  return {
    copyPath: (path) => {
      const target = resolve(path);
      copyTextWithHaptic(formatFilePathForClipboard(target.path, target.absolute));
    },
    addToChat:
      canOperate && environmentId !== null && draftKey !== null
        ? (path) => {
            if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return;
            const edit = getQueuedRunEdit(draftKey);
            // A pending save already captured the edit's text and clears that draft on success.
            const key =
              edit !== null && !isQueuedRunEditSaving(draftKey)
                ? queuedEditDraftKey(draftKey, edit.runId)
                : draftKey;
            const draft = getComposerDraftSnapshot(key);
            setComposerDraftText(key, appendComposerFileLink(draft.text, resolve(path).path));
            void Haptics.selectionAsync().catch(() => {});
          }
        : undefined,
  };
}
