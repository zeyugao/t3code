import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  arrayElementsEqual,
  parseThreadKey,
  threadKey,
} from "@t3tools/client-runtime/state/entities";
import {
  deriveWorkflowGroups,
  projectedSubagentsToRuntime,
} from "@t3tools/client-runtime/state/subagentRuntime";
import {
  deriveThreadRelationshipGraph,
  immediateThreadRelationships,
  isParentThreadRelationship,
  orderWebThreadLineageRows,
} from "@t3tools/client-runtime/state/thread-relationships";
import {
  countRunningThreadAgents,
  isPreviousThreadAgentStatus,
} from "@t3tools/client-runtime/state/thread-subagents";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  OrchestrationV2Subagent,
  OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react-native";
import { use, useEffect } from "react";

import {
  environmentThreadDetails,
  environmentThreadShells,
  threadFamilies,
} from "../../state/threads";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { useArchivedThreadSnapshots } from "../archive/useArchivedThreadSnapshots";

const EMPTY_THREADS: ReadonlyArray<OrchestrationV2ThreadShell> = [];
const EMPTY_THREADS_ATOM = Atom.make(EMPTY_THREADS);
const EMPTY_SUBAGENTS: ReadonlyArray<OrchestrationV2Subagent> = [];

function parentThreadId(shell: OrchestrationV2ThreadShell) {
  return shell.forkedFrom?.type === "run"
    ? shell.forkedFrom.threadId
    : shell.lineage.parentThreadId;
}

const relatedShellsAtom = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  let previous = EMPTY_THREADS;
  return Atom.make((get) => {
    const projection = get(environmentThreadDetails.quietThreadAtom(ref))?.projection;
    const children = new Set(projection?.subagents.map((agent) => agent.childThreadId));
    const shells = get(environmentThreadShells.environmentThreadsAtom(ref.environmentId));
    const next = shells
      .filter(
        (shell) =>
          shell.id === ref.threadId ||
          children.has(shell.id) ||
          parentThreadId(shell) === ref.threadId,
      )
      .map(
        (shell) =>
          get(
            environmentThreadShells.quietThreadShellAtom({
              environmentId: ref.environmentId,
              threadId: shell.id,
            }),
          )?.source ?? shell,
      );
    if (arrayElementsEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.setIdleTTL(0));
});

export type ThreadAgentRelationship =
  | {
      readonly kind: "local";
      readonly threadId: ThreadId;
      readonly shell: OrchestrationV2ThreadShell | null;
      readonly agent: OrchestrationV2Subagent | undefined;
      readonly status: string | null;
    }
  | {
      readonly kind: "projected";
      readonly agent: OrchestrationV2Subagent;
      readonly status: OrchestrationV2Subagent["status"];
    };

export function useThreadAgentRelationships(target: ScopedThreadRef | null, loadHistory = false) {
  const registry = use(RegistryContext);
  const messages = useMessages();
  const familyEnvironmentId = loadHistory ? target?.environmentId : undefined;
  const familyThreadId = loadHistory ? target?.threadId : undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- while the inspector is open, merge the on-demand family with the live shell.
  useEffect(() => {
    if (familyEnvironmentId !== undefined && familyThreadId !== undefined) {
      return threadFamilies.mount(registry, familyEnvironmentId, familyThreadId);
    }
  }, [familyEnvironmentId, familyThreadId, registry]);

  const projection = useQuietThreadStructure(target)?.projection ?? null;
  const shells = useAtomValue(target ? relatedShellsAtom(threadKey(target)) : EMPTY_THREADS_ATOM);
  const archived = useArchivedThreadSnapshots(
    familyEnvironmentId === undefined ? [] : [familyEnvironmentId],
  );
  const hidden = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const subagents = projection?.subagents ?? EMPTY_SUBAGENTS;
  const projected = new Map(
    subagents.flatMap((agent) =>
      agent.childThreadId === null ? [] : [[agent.childThreadId, agent] as const],
    ),
  );
  const workflowGroups = new Map(
    deriveWorkflowGroups(projectedSubagentsToRuntime(subagents), messages).map((group) => [
      group.workflow.id,
      group,
    ]),
  );
  const archivedChildren = archived.snapshots
    .find((entry) => entry.environmentId === familyEnvironmentId)
    ?.snapshot.threads.filter(
      (shell) => parentThreadId(shell) === target?.threadId || projected.has(shell.id),
    );
  const graph = deriveThreadRelationshipGraph({
    threads: [...shells, ...(archivedChildren ?? [])],
    projection,
  });
  const local: Extract<ThreadAgentRelationship, { kind: "local" }>[] = [];
  if (target !== null) {
    const relationships = orderWebThreadLineageRows({
      graph,
      rows: immediateThreadRelationships(graph, target.threadId),
      currentThreadId: target.threadId,
      mergeTargetThreadId: null,
    });
    for (const { threadId, edge } of relationships) {
      const shell = graph.nodes.get(threadId)?.thread ?? null;
      if (
        edge.kind !== "subagent" ||
        isParentThreadRelationship(edge, target.threadId) ||
        shell?.lineage.sideChat === true ||
        hidden.has(threadKey({ environmentId: target.environmentId, threadId }))
      )
        continue;
      const agent = projected.get(threadId);
      local.push({
        kind: "local",
        threadId,
        shell,
        agent,
        status: (agent ? workflowGroups.get(agent.id)?.workflow.status : undefined) ?? edge.status,
      });
    }
  }
  const projectedRows: ThreadAgentRelationship[] = subagents
    .filter(
      (agent) =>
        agent.remoteChild !== undefined ||
        (agent.childThreadId === null && agent.status === "running"),
    )
    .map((agent) => ({ kind: "projected", agent, status: agent.status }));
  const activeLocal = local.filter((row) => !isPreviousThreadAgentStatus(row.status));
  const active = [
    ...activeLocal,
    ...projectedRows.filter((row) => !isPreviousThreadAgentStatus(row.status)),
  ];
  const previous = [...local, ...projectedRows].filter((row) =>
    isPreviousThreadAgentStatus(row.status),
  );

  return {
    active,
    previous,
    workflowGroups,
    runningCount: countRunningThreadAgents(activeLocal, subagents),
  };
}
