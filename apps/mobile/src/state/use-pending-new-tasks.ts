import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope, AuthTerminalReadScope } from "@t3tools/contracts/auth";
import * as Atom from "effect/reactivity/Atom";
import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMessages } from "gt-react-native";
import { useMemo } from "react";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  buildPendingNewTasks,
  isQueuedCreationSending,
  type PendingNewTask,
  type ThreadOutboxSendGate,
} from "./pending-new-tasks-model";
import { pendingThreadCreationOutcomesAtom, withLaunchingThreads } from "./pending-thread-creation";
import { flattenQueuedThreadMessages } from "./thread-outbox-model";
import { environmentThreadShells } from "./threads";
import { newTaskComposerDraftsAtom } from "./use-composer-drafts";
import {
  editingQueuedMessageIdsAtom,
  retryingQueuedMessageIdsAtom,
  threadOutboxShellStatusesAtom,
  useThreadOutboxMessages,
} from "./use-thread-outbox";
import { environmentSession, sessionHasScope } from "./session";
import { workspaceConnections } from "./workspace";
import { terminalEnvironment } from "./terminal";
import { scopedThreadKey } from "../lib/scopedEntities";

export type {
  PendingDraftTask,
  PendingNewTask,
  PendingQueuedTask,
} from "./pending-new-tasks-model";

const threadOutboxSendGateAtom = Atom.make((get): ThreadOutboxSendGate => {
  const connected = get(workspaceConnections.environmentsAtom).flatMap((environment) =>
    environment.connectionState === "connected" ? [environment.environmentId] : [],
  );
  return {
    connectedEnvironmentIds: new Set(connected),
    operableEnvironmentIds: new Set(
      connected.filter((environmentId) =>
        sessionHasScope(
          get(environmentSession.sessionStateAtom(environmentId)),
          AuthOrchestrationOperateScope,
        ),
      ),
    ),
    shellStatuses: get(threadOutboxShellStatusesAtom),
    retryingMessageIds: get(retryingQueuedMessageIdsAtom),
    heldMessageIds: get(editingQueuedMessageIdsAtom),
  };
}).pipe(Atom.withLabel("mobile:pending-new-tasks:send-gate"));

const liveDraftTerminalKeysAtom = Atom.make((get) => {
  const drafts = get(newTaskComposerDraftsAtom);
  const reserved = new Set<string>();
  const environments = new Set<EnvironmentId>();
  for (const { project } of Object.values(drafts)) {
    if (project?.terminalThreadId === undefined) continue;
    reserved.add(scopedThreadKey(project.environmentId, project.terminalThreadId));
    environments.add(project.environmentId);
  }
  const live = new Set<string>();
  for (const environmentId of environments) {
    if (
      !sessionHasScope(
        get(environmentSession.sessionStateAtom(environmentId)),
        AuthTerminalReadScope,
      )
    )
      continue;
    const result = get(terminalEnvironment.metadata({ environmentId, input: null }));
    for (const session of AsyncResult.getOrElse(result, () => [])) {
      if (session.status !== "running" && session.status !== "starting") continue;
      const key = scopedThreadKey(environmentId, ThreadId.make(session.threadId));
      if (reserved.has(key)) live.add(key);
    }
  }
  return live;
}).pipe(
  Atom.withEquality(
    (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
      a.size === b.size && [...a].every((key) => b.has(key)),
  ),
);

export function usePendingNewTasks(): ReadonlyArray<PendingNewTask> {
  const resolve = useMessages();
  const queuedMessagesByThreadKey = useThreadOutboxMessages();
  const drafts = useAtomValue(newTaskComposerDraftsAtom);
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const sendGate = useAtomValue(threadOutboxSendGateAtom);
  const liveDraftTerminalKeys = useAtomValue(liveDraftTerminalKeysAtom);
  // A delivered creation can stay queued after its thread is live and hidden.
  const queuedMessages = flattenQueuedThreadMessages(queuedMessagesByThreadKey).filter(
    (message) => !hiddenKeys.has(threadKey(message)),
  );
  return buildPendingNewTasks(
    {
      queuedMessages,
      drafts,
      sendGate,
      liveDraftTerminalKeys,
    },
    resolve,
  );
}

/** The list's threads, with creations the outbox is sending placed as working. */
export function useLaunchingThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> {
  const resolve = useMessages();
  const queuedMessagesByThreadKey = useThreadOutboxMessages();
  const outcomes = useAtomValue(pendingThreadCreationOutcomesAtom);
  const hiddenThreadKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const sendGate = useAtomValue(threadOutboxSendGateAtom);
  return useMemo(() => {
    const launches = [
      ...flattenQueuedThreadMessages(queuedMessagesByThreadKey).filter((message) =>
        isQueuedCreationSending(message, sendGate),
      ),
      ...Object.values(outcomes).flatMap((outcome) =>
        outcome.kind === "delivered" ? [outcome.message] : [],
      ),
    ];
    return withLaunchingThreads({ threads, launches, hiddenThreadKeys }, resolve);
  }, [threads, queuedMessagesByThreadKey, outcomes, hiddenThreadKeys, sendGate, resolve]);
}
