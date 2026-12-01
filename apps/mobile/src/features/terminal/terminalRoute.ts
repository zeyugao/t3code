import { StackActions } from "@react-navigation/native";

export interface DraftTerminalWorkspace {
  readonly projectId: string;
  readonly worktreePath: string | null;
  readonly composerDraftKey: string;
}

export type ThreadTerminalRouteParams = {
  readonly environmentId: string;
  readonly threadId: string;
  readonly terminalId?: string;
  readonly draftWorkspace?: DraftTerminalWorkspace;
};

export function terminalBackAction(params: ThreadTerminalRouteParams) {
  const { environmentId, threadId, draftWorkspace } = params;
  return StackActions.replace(
    "Thread",
    draftWorkspace?.projectId
      ? {
          draft: {
            environmentId,
            projectId: draftWorkspace.projectId,
            worktreePath: draftWorkspace.worktreePath,
            draftId: draftWorkspace.composerDraftKey,
          },
        }
      : { environmentId, threadId },
  );
}
