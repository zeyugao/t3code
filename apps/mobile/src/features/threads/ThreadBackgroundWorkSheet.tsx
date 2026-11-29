import { CommandTaskActions } from "./CommandTaskActions";
import {
  StackActions,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  deriveThreadPendingBackgroundTasks,
  findThreadWorkCommand,
  presentPendingBackgroundWork,
} from "@t3tools/client-runtime/state/thread-execution";
import {
  subagentThreadTarget,
  type SubagentThreadTarget,
} from "@t3tools/client-runtime/state/thread-subagents";
import type { ThreadStructureTurnItem } from "@t3tools/client-runtime/state/models";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import {
  turnItemDetailRevision,
  turnItemOutputText,
} from "@t3tools/client-runtime/work-log/item-detail";
import {
  type EnvironmentId,
  type OrchestrationV2PendingBackgroundTask,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SheetHeader } from "../../components/ui/SheetHeader";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useLinkedThreadReach } from "../../state/linkedThread";
import { environmentThreadDetails, environmentThreadShells } from "../../state/threads";
import { useOpenLinkedThreadRead } from "./useOpenLinkedThread";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { ThreadCommandOutput, useCommandOutputStreaming } from "./thread-command-output";

const KIND_LABELS = {
  subagent: msg("Subagent"),
  command: msg({ context: "noun, a running shell command" })`Command`,
  monitor: msg({ context: "noun, a background watcher task" })`Monitor`,
  background_task: msg("Background task"),
} as const;

type BackgroundWorkTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
type Task = OrchestrationV2PendingBackgroundTask;
type CommandItem = Extract<ThreadStructureTurnItem, { type: "command_execution" }>;
type WorkRow = {
  readonly task: Task;
  readonly item: CommandItem | undefined;
  readonly itemId: TurnItemId | undefined;
  readonly threadId: ThreadId;
  readonly label: string;
};

export function ThreadBackgroundWorkSheet({ route }: StaticScreenProps<BackgroundWorkTarget>) {
  const navigation = useNavigation();
  const openLinkedRead = useOpenLinkedThreadRead();
  const focused = useIsFocused();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const target = route.params;
  const threadRef = scopeThreadRef(target.environmentId, target.threadId);
  const thread = useAtomValue(environmentThreadShells.threadShellAtom(threadRef));
  const detail = useAtomValue(environmentThreadDetails.threadAtom(threadRef));
  const projection = detail?.projection;
  const tasks = deriveThreadPendingBackgroundTasks(projection ?? null, thread ?? null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const turnItems = projection?.turnItems ?? [];
  const labels = new Map(
    presentPendingBackgroundWork(tasks, m)?.items.map((item) => [item.taskId, item.label]),
  );
  const subagentTargets = tasks.map((task) => {
    const turnItem = turnItems.findLast((item) =>
      task.itemId !== undefined
        ? item.id === task.itemId
        : item.nativeItemRef?.nativeId === (task.nativeItemId ?? task.taskId),
    );
    return {
      childThreadId: task.kind === "subagent" ? (task.childThreadId ?? null) : null,
      remoteChild: turnItem?.type === "subagent" ? turnItem.remoteChild : undefined,
    };
  });
  const reach = useLinkedThreadReach(target.environmentId, subagentTargets);
  const openThread = (child: SubagentThreadTarget, title: string) => {
    void Haptics.selectionAsync();
    if (child.linked !== undefined) {
      openLinkedRead(child, child.linked, title, { source: target, replace: true });
      return;
    }
    // A thread replaces the leaf sheet so workspace back navigation still works.
    navigation.dispatch(
      StackActions.replace("Thread", {
        environmentId: child.environmentId,
        threadId: child.threadId,
      }),
    );
  };
  const content = (
    <ScreenScrollView
      nestedScrollEnabled
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="px-5 pb-6"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      {tasks.length === 0 ? (
        <Text className="pt-6 text-center text-sm text-foreground-muted">
          <T>Nothing running in the background.</T>
        </Text>
      ) : (
        tasks.map((task, index) => {
          const item = findThreadWorkCommand(task, turnItems);
          const row = {
            task,
            item,
            itemId: task.itemId ?? item?.id,
            threadId: task.sourceThreadId ?? item?.threadId ?? target.threadId,
            label: labels.get(task.taskId) ?? m(KIND_LABELS[task.kind]),
          };
          const key = JSON.stringify([row.threadId, row.itemId ?? task.taskId]);
          const isExpanded = expanded === key;
          return (
            <BackgroundWorkRow
              key={key}
              environmentId={target.environmentId}
              row={row}
              status={backgroundWorkHoldsCompletion([task]) ? gt`Waiting` : gt`Running`}
              expanded={isExpanded}
              focused={focused}
              openTarget={
                task.kind === "subagent"
                  ? subagentThreadTarget(
                      subagentTargets[index]!,
                      target.environmentId,
                      reach.ownConnection,
                      reach.isLinked,
                    )
                  : null
              }
              onToggle={() => setExpanded(isExpanded ? null : key)}
              onOpen={openThread}
            />
          );
        })
      )}
    </ScreenScrollView>
  );
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Background work`} onClose={() => navigation.goBack()} />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}

function BackgroundWorkRow(props: {
  readonly environmentId: EnvironmentId;
  readonly row: WorkRow;
  readonly status: string;
  readonly expanded: boolean;
  readonly focused: boolean;
  readonly onToggle: () => void;
  readonly openTarget: SubagentThreadTarget | null;
  readonly onOpen: (child: SubagentThreadTarget, title: string) => void;
}) {
  const { task, item, itemId, threadId, label } = props.row;
  const gt = useGT();
  const { openTarget } = props;
  const command = task.command ?? item?.input;
  const canExpand = command !== undefined || itemId !== undefined;
  const onPress = openTarget
    ? () => props.onOpen(openTarget, label)
    : canExpand
      ? props.onToggle
      : null;
  const row = (
    <View className="min-h-[48px] flex-row items-center gap-3 py-2">
      <SymbolView
        name={
          task.kind === "subagent" ? "person.2" : task.kind === "monitor" ? "clock" : "terminal"
        }
        size={15}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
      />
      <View className="min-w-0 flex-1">
        <Text className="font-t3-medium text-sm text-foreground" numberOfLines={2}>
          {command && !task.description?.trim() ? commandDisplayText(command) : label}
        </Text>
        <Text className="text-xs text-foreground-muted">{props.status}</Text>
      </View>
      {onPress === null ? null : (
        <SymbolView
          name={props.expanded ? "chevron.down" : "chevron.right"}
          size={12}
          tintColorClassName="accent-icon-subtle"
        />
      )}
    </View>
  );
  const output =
    props.focused && itemId !== undefined ? (
      <BackgroundCommandOutput
        environmentId={props.environmentId}
        threadId={threadId}
        itemId={itemId}
        item={item}
      />
    ) : null;
  return (
    <View className="border-b border-border">
      {onPress === null ? (
        <View accessible>{row}</View>
      ) : (
        <Pressable
          accessibilityRole={openTarget ? "link" : "button"}
          accessibilityLabel={openTarget ? gt`Open subagent ${{ label }}` : undefined}
          accessibilityState={openTarget ? undefined : { expanded: props.expanded }}
          onPress={onPress}
          className="active:opacity-70"
        >
          {row}
        </Pressable>
      )}
      {props.expanded ? (
        <View className="mb-3 rounded-xl bg-subtle px-3 py-2">
          {command ? (
            <Text selectable className="font-mono text-xs">
              {command}
            </Text>
          ) : null}
          {item && (item.commandControl || item.background) ? (
            <CommandTaskActions item={item} environmentId={props.environmentId}>
              {output}
            </CommandTaskActions>
          ) : (
            output
          )}
        </View>
      ) : null}
    </View>
  );
}

function BackgroundCommandOutput(
  props: BackgroundWorkTarget & {
    readonly itemId: TurnItemId;
    readonly item: CommandItem | undefined;
  },
) {
  const streams = useCommandOutputStreaming(props.environmentId);
  const { themeAppearance } = useAppearancePreferences();
  const gt = useGT();
  const detail = useEnvironmentQuery(
    streams
      ? null
      : orchestrationEnvironment.turnItem({
          environmentId: props.environmentId,
          input: {
            threadId: props.threadId,
            itemId: props.itemId,
            revision: props.item ? turnItemDetailRevision(props.item) : undefined,
          },
        }),
  );
  if (streams) {
    return (
      <ThreadCommandOutput
        environmentId={props.environmentId}
        threadId={props.threadId}
        itemId={props.itemId}
        themeAppearance={themeAppearance}
      />
    );
  }
  const item = detail.data?.item ?? props.item;
  const output = item ? turnItemOutputText(item) : null;
  const message = detail.error
    ? gt`Couldn't load output: ${{ error: detail.error }}`
    : detail.data === null
      ? gt`Loading output…`
      : gt`No output.`;
  return (
    <Text selectable className="pt-2 font-mono text-xs text-foreground-muted">
      {output ?? message}
    </Text>
  );
}
