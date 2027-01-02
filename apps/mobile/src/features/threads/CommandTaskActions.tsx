import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Dialog from "../../components/ui/Dialog";
import { backgroundCommandWaitAction } from "@t3tools/client-runtime/state/thread-execution";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2CommandLogPage,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { useGT, useMessages } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export function CommandTaskActions(props: {
  readonly environmentId: EnvironmentId;
  readonly task?: OrchestrationV2PendingBackgroundTask | undefined;
  readonly children?: ReactNode;
  readonly item: Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;
}) {
  const gt = useGT();
  const { item, environmentId } = props;
  const m = useMessages();
  const operate = useAtomCommand(orchestrationEnvironment.controlCommandExecution);
  const readLog = useAtomCommand(orchestrationEnvironment.readCommandLogPage);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const [pending, setPending] = useState(false);
  const [page, setPage] = useState<OrchestrationV2CommandLogPage | null>(null);
  const input = { threadId: item.threadId, itemId: item.id };

  const control = async (action: "wait" | "unwait" | "stop" | "promote") => {
    setPending(true);
    const result = await operate({ environmentId, input: { ...input, action } }).finally(() =>
      setPending(false),
    );
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const message = errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`;
      Dialog.alert(gt`Could not update thread`, message);
    }
  };
  const showPage = async (before?: number) => {
    setPending(true);
    const result = await readLog({
      environmentId,
      input: { ...input, ...(before === undefined ? {} : { before }) },
    }).finally(() => setPending(false));
    if (result._tag === "Success") setPage(result.value);
  };

  const running = isOrchestrationV2WorkActive(item.status);
  const action = canOperate && running ? item.commandControl : undefined;
  const wait = canOperate ? backgroundCommandWaitAction(item, props.task) : null;
  const canReadHistory =
    item.background && (item.commandArchive || (running && item.commandControl === "stop"));
  if (!action && !canReadHistory && !item.terminationReason && page === null) return props.children;
  return (
    <View className="gap-2 pt-1.5">
      {item.terminationReason ? (
        <Text className="text-xs text-foreground-muted">{item.terminationReason}</Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        {action ? (
          <Button
            size="large"
            tone={action === "stop" ? "danger" : "secondary"}
            disabled={pending}
            onPress={() => void control(action)}
            label={
              action === "promote" ? gt`Move to background` : gt({ context: "verb, button" })`Stop`
            }
          />
        ) : null}
        {wait ? (
          <Button
            size="large"
            tone="secondary"
            label={m(wait.label)}
            onPress={() => void control(wait.action)}
            disabled={pending}
          />
        ) : null}
        {canReadHistory && page === null ? (
          <Button
            size="large"
            tone="secondary"
            disabled={pending}
            onPress={() => void showPage()}
            label={gt`Log history`}
          />
        ) : null}
        {page !== null ? (
          <>
            {page.before !== null ? (
              <Button
                size="large"
                tone="secondary"
                disabled={pending}
                onPress={() => void showPage(page.before ?? undefined)}
                label={gt`Earlier output`}
              />
            ) : null}
            <Button
              size="large"
              tone="secondary"
              disabled={pending}
              onPress={() => setPage(null)}
              label={gt`Close log history`}
            />
          </>
        ) : null}
      </View>
      {page !== null ? (
        <ScrollView nestedScrollEnabled className="max-h-60">
          <Text selectable className="font-mono text-xs">
            {page.text}
          </Text>
        </ScrollView>
      ) : (
        props.children
      )}
    </View>
  );
}
