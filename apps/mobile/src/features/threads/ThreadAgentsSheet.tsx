import {
  THREAD_RELATIONSHIP_INITIAL_COUNT,
  THREAD_RELATIONSHIP_PAGE_SIZE,
} from "@t3tools/client-runtime/state/thread-relationships";
import { resolveCurrentSubagentRun } from "@t3tools/client-runtime/state/thread-subagents";
import {
  isOrchestrationV2WorkActive,
  type EnvironmentId,
  type OrchestrationV2Subagent,
  type ThreadId,
} from "@t3tools/contracts";
import { deriveSubagentElapsedMs } from "@t3tools/shared/orchestrationTiming";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as DateTime from "effect/DateTime";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SheetHeader } from "../../components/ui/SheetHeader";
import { AppText as Text } from "../../components/ui/AppText";
import { SubagentRow } from "./SubagentRow";
import { useVisibleSecondClock } from "./use-visible-second-clock";
import { SubagentStopButton } from "./SubagentStopButton";
import { ThreadWorkflowGroup } from "./ThreadWorkflowGroup";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import {
  resolveSubagentRowPresentation,
  subagentThreadTarget,
  type SubagentThreadTarget,
} from "./threadAgentsPresentation";
import { useLinkedThreadReach } from "../../state/linkedThread";

import { useOpenThreadInspector } from "./thread-inspector-navigation";
import { useOpenLinkedThreadRead } from "./useOpenLinkedThread";
import {
  useThreadAgentRelationships,
  type ThreadAgentRelationship,
} from "./use-thread-agent-relationships";

type AgentsTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

export function ThreadAgentsSheet({ route }: StaticScreenProps<AgentsTarget>) {
  const target = route.params;
  const navigation = useNavigation();
  const openInspector = useOpenThreadInspector();
  const openLinkedRead = useOpenLinkedThreadRead();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const messages = useMessages();
  const { active, previous, workflowGroups } = useThreadAgentRelationships(target, true);

  const openChildThread = (child: SubagentThreadTarget, title: string | null = null) => {
    void Haptics.selectionAsync();
    if (child.linked !== undefined) {
      openLinkedRead(child, child.linked, title, { source: target, replace: true });
      return;
    }
    if (
      openInspector(target, {
        type: "thread",
        environmentId: child.environmentId,
        threadId: child.threadId,
      })
    )
      return;
    // Replace this leaf sheet so the child enters the workspace stack expected by Home's Back button.
    navigation.dispatch(
      StackActions.replace("Thread", {
        environmentId: child.environmentId,
        threadId: child.threadId,
      }),
    );
  };

  const renderAgent = (relationship: ThreadAgentRelationship) => {
    const subagent = relationship.agent;
    const status = displayAgentStatus(relationship.status);
    const key = relationship.kind === "local" ? relationship.threadId : subagent?.id;
    if (subagent === undefined) {
      const title = relationship.kind === "local" ? relationship.shell?.title : undefined;
      if (relationship.kind !== "local") return null;
      const detail =
        status === undefined
          ? undefined
          : resolveSubagentRowPresentation(
              {
                title: null,
                prompt: "",
                status,
                result: null,
                childThreadId: relationship.threadId,
              },
              false,
              messages,
            ).statusLabel;
      return (
        <ListRow
          key={key}
          icon="person.2"
          label={title ?? gt("Subagent")}
          detail={detail}
          onPress={() =>
            openChildThread({
              environmentId: target.environmentId,
              threadId: relationship.threadId,
            })
          }
        />
      );
    }
    const group = workflowGroups.get(subagent.id);
    const run =
      relationship.kind === "local" && group === undefined
        ? resolveCurrentSubagentRun(
            subagent.status,
            DateTime.toEpochMillis(
              subagent.completedAt ?? subagent.startedAt ?? subagent.updatedAt,
            ),
            relationship.shell,
          )
        : null;
    const current = run ? { ...subagent, ...run, progress: undefined, result: null } : subagent;
    const showStop =
      relationship.kind !== "local" ||
      (current.startedAt !== null &&
        (subagent.origin === "app_owned" || isOrchestrationV2WorkActive(subagent.status)));
    return group === undefined ? (
      <View key={key} className="border-b border-border">
        <AgentRow
          subagent={current}
          status={status ?? current.status}
          showStop={showStop}
          environmentId={target.environmentId}
          onOpen={openChildThread}
        />
      </View>
    ) : (
      <ThreadWorkflowGroup
        key={key}
        environmentId={target.environmentId}
        subagent={subagent}
        group={group}
        onOpen={(threadId) => openChildThread({ environmentId: target.environmentId, threadId })}
      />
    );
  };

  const content = (
    <ScrollView
      nestedScrollEnabled
      className="flex-1"
      // UIKit must inset content beneath the floating translucent iOS header.
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="gap-4 px-5 pt-4 pb-6"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      {active.length === 0 && previous.length === 0 ? (
        <Text className="pt-6 text-center text-sm text-foreground-muted">
          <T>No agents yet</T>
        </Text>
      ) : (
        <>
          <AgentSection rows={active} renderAgent={renderAgent} />
          <AgentSection title={gt("Previous agents")} rows={previous} renderAgent={renderAgent} />
        </>
      )}
    </ScrollView>
  );

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt("Agents")} onClose={() => navigation.goBack()} />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}

function AgentSection(props: {
  readonly title?: string;
  readonly rows: ReadonlyArray<ThreadAgentRelationship>;
  readonly renderAgent: (row: ThreadAgentRelationship) => ReactNode;
}) {
  const gt = useGT();
  const [visibleCount, setVisibleCount] = useState(THREAD_RELATIONSHIP_INITIAL_COUNT);
  if (props.rows.length === 0) return null;
  const nextPageCount = Math.min(props.rows.length - visibleCount, THREAD_RELATIONSHIP_PAGE_SIZE);
  return (
    <ListSection title={props.title}>
      {props.rows.slice(0, visibleCount).map(props.renderAgent)}
      {nextPageCount > 0 ? (
        <ListRow
          icon="plus"
          label={gt("Show {count} more", { count: nextPageCount })}
          onPress={() => setVisibleCount(visibleCount + THREAD_RELATIONSHIP_PAGE_SIZE)}
        />
      ) : null}
    </ListSection>
  );
}

function displayAgentStatus(status: string | null): OrchestrationV2Subagent["status"] | undefined {
  switch (status) {
    case "starting":
    case "preparing":
    case "queued":
      return "pending";
    case "error":
      return "failed";
    case "idle":
    case "pending":
    case "running":
    case "waiting":
    case "completed":
    case "failed":
    case "cancelled":
    case "interrupted":
      return status;
    default:
      return undefined;
  }
}

function AgentRow(props: {
  readonly environmentId: EnvironmentId;
  readonly subagent: OrchestrationV2Subagent;
  readonly status: OrchestrationV2Subagent["status"];
  readonly showStop: boolean;
  readonly onOpen: (child: SubagentThreadTarget, title: string | null) => void;
}) {
  const { subagent } = props;
  const gt = useGT();
  const reach = useLinkedThreadReach(props.environmentId, [subagent]);
  const target = subagentThreadTarget(
    subagent,
    props.environmentId,
    reach.ownConnection,
    reach.isLinked,
  );

  const row = (
    <View className="py-3.5">
      <SubagentRow
        environmentId={props.environmentId}
        subagent={{ ...subagent, status: props.status }}
        canOpenRemote={target !== null}
        elapsed={<AgentElapsed subagent={subagent} />}
      />
    </View>
  );

  const content =
    target === null ? (
      <View
        accessible
        className="min-w-0 flex-1"
        accessibilityHint={gt("Provider-managed agent. Its work appears in the transcript.")}
      >
        {row}
      </View>
    ) : (
      <Pressable
        accessibilityRole="link"
        accessibilityHint={
          target.linked === undefined
            ? gt("Opens this agent's thread")
            : gt("Opens a read-only view of this agent's thread on {label}", {
                label: target.linked.label,
              })
        }
        onPress={() => props.onOpen(target, subagent.title)}
        className="min-w-0 flex-1 active:opacity-70"
      >
        {row}
      </Pressable>
    );

  return (
    <View className="flex-row items-center px-4">
      {content}
      {props.showStop ? (
        <SubagentStopButton environmentId={props.environmentId} subagent={subagent} />
      ) : null}
    </View>
  );
}

function AgentElapsed(props: { readonly subagent: OrchestrationV2Subagent }) {
  const elapsed = useSubagentElapsed(props.subagent);
  return elapsed === null ? null : (
    <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">{elapsed}</Text>
  );
}

function useSubagentElapsed(
  subagent: Pick<OrchestrationV2Subagent, "status" | "startedAt" | "completedAt">,
): string | null {
  const running = isOrchestrationV2WorkActive(subagent.status);
  const nowMs = useVisibleSecondClock(running);
  const messages = useMessages();
  const elapsedMs = deriveSubagentElapsedMs(
    {
      status: subagent.status,
      startedAt: subagent.startedAt === null ? null : DateTime.formatIso(subagent.startedAt),
      completedAt: subagent.completedAt === null ? null : DateTime.formatIso(subagent.completedAt),
    },
    nowMs,
  );
  return elapsedMs === null || elapsedMs === 0 ? null : formatDuration(elapsedMs, messages);
}
