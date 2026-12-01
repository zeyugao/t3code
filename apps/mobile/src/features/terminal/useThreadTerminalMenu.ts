import { useNavigation } from "@react-navigation/native";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { AuthTerminalOperateScope, AuthTerminalReadScope } from "@t3tools/contracts/auth";
import type { ProjectScript } from "@t3tools/contracts/project";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import {
  projectScriptCwd,
  projectScriptRuntimeEnv,
  projectScriptTerminalInput,
  resolveProjectScripts,
} from "@t3tools/shared/projectScripts";
import { useGT, useMessages } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironmentServerConfig } from "../../state/entities";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import {
  flushComposerDrafts,
  getComposerDraftSnapshot,
  reserveNewTaskDraftTerminalThread,
} from "../../state/use-composer-drafts";
import { useKnownTerminalSessions } from "../../state/use-terminal-session";
import {
  resolvePreferredThreadWorktreePath,
  stagePendingTerminalLaunch,
  type PendingTerminalLaunch,
} from "./terminalLaunchContext";
import {
  buildTerminalMenuSessions,
  nextOpenTerminalId,
  resolveProjectScriptTerminalId,
} from "./terminalMenu";
import type { DraftTerminalWorkspace, ThreadTerminalRouteParams } from "./terminalRoute";

export function useThreadTerminalMenu({
  thread,
  project,
  threadDetailWorktreePath = null,
  draftWorkspace,
}: {
  readonly thread: Pick<EnvironmentThreadShell, "environmentId" | "id" | "worktreePath"> | null;
  readonly project: EnvironmentProject | null;
  readonly threadDetailWorktreePath?: string | null;
  readonly draftWorkspace?: DraftTerminalWorkspace;
}) {
  const navigation = useNavigation();
  const messages = useMessages();
  const gt = useGT();
  const environmentId = thread?.environmentId ?? null;
  const canReadTerminal = useEnvironmentScope(environmentId, AuthTerminalReadScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const settings = useEnvironmentServerConfig(environmentId)?.settings ?? DEFAULT_SERVER_SETTINGS;
  const { sessions: knownSessions } = useKnownTerminalSessions({
    environmentId,
    threadId: thread?.id ?? null,
  });
  const terminalSessions = buildTerminalMenuSessions(
    { knownSessions: knownSessions ?? [], workspaceRoot: project?.workspaceRoot ?? null },
    messages,
  );

  const openTerminal = async (terminalId?: string | null, launch?: PendingTerminalLaunch) => {
    if (!thread || !project?.workspaceRoot) return;
    if (draftWorkspace) {
      const key = draftWorkspace.composerDraftKey;
      if (
        !readEnvironmentScope(thread.environmentId, AuthTerminalOperateScope) ||
        !reserveNewTaskDraftTerminalThread(
          key,
          { environmentId: project.environmentId, projectId: project.id },
          thread.id,
        )
      )
        return;
      try {
        await flushComposerDrafts();
      } catch (error) {
        Dialog.alert(
          gt`Could not save task`,
          errorDisplayMessage(error, messages) ?? gt`Try again.`,
        );
        return;
      }
      const stamp = getComposerDraftSnapshot(key).project;
      if (
        !navigation.isFocused() ||
        stamp?.environmentId !== project.environmentId ||
        stamp.projectId !== project.id ||
        stamp.terminalThreadId !== thread.id ||
        !readEnvironmentScope(thread.environmentId, AuthTerminalOperateScope)
      )
        return;
    }
    if (terminalId && launch) {
      stagePendingTerminalLaunch({
        target: { environmentId: thread.environmentId, threadId: thread.id, terminalId },
        launch,
      });
    }
    const params: ThreadTerminalRouteParams = {
      environmentId: thread.environmentId,
      threadId: thread.id,
      ...(terminalId ? { terminalId } : {}),
      ...(draftWorkspace ? { draftWorkspace } : {}),
    };
    navigation.navigate("ThreadTerminal", params);
  };

  const uniqueTerminalSuffix = () =>
    knownSessions === null ||
    !environmentId ||
    !readEnvironmentScope(environmentId, AuthTerminalReadScope)
      ? { uniqueSuffix: uuidv4() }
      : {};
  const terminalIds = terminalSessions.map((session) => session.terminalId);

  return {
    canOpenTerminal:
      thread !== null &&
      Boolean(project?.workspaceRoot) &&
      (canOperateTerminal || (!draftWorkspace && canReadTerminal)),
    canOperateTerminal,
    projectScripts: project ? resolveProjectScripts(settings, project) : [],
    terminalSessions,
    onOpenTerminal: (terminalId?: string | null) => {
      if (
        environmentId &&
        (readEnvironmentScope(environmentId, AuthTerminalReadScope) ||
          readEnvironmentScope(environmentId, AuthTerminalOperateScope))
      ) {
        void openTerminal(terminalId);
      }
    },
    onOpenNewTerminal: () => {
      if (!environmentId || !readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
      void openTerminal(
        nextOpenTerminalId({ listedTerminalIds: terminalIds, ...uniqueTerminalSuffix() }),
      );
    },
    onRunProjectScript: async (script: ProjectScript) => {
      if (
        !thread ||
        !project?.workspaceRoot ||
        !readEnvironmentScope(thread.environmentId, AuthTerminalOperateScope)
      ) {
        return;
      }
      const terminalId = resolveProjectScriptTerminalId({
        existingTerminalIds: terminalIds,
        ...uniqueTerminalSuffix(),
        hasRunningTerminal: terminalSessions.some(
          (session) => session.status === "running" || session.status === "starting",
        ),
      });
      const worktreePath = resolvePreferredThreadWorktreePath({
        threadShellWorktreePath: thread.worktreePath ?? null,
        threadDetailWorktreePath,
      });
      const workspace = { project: { cwd: project.workspaceRoot }, worktreePath };
      await openTerminal(terminalId, {
        cwd: projectScriptCwd(workspace),
        worktreePath,
        env: projectScriptRuntimeEnv(workspace),
        initialInput: projectScriptTerminalInput(script.command),
        stopOnSettle: script.stopOnSettle ?? false,
      });
    },
  };
}
