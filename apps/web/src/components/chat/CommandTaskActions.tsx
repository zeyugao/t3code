import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { toastManager } from "../ui/toast";
import { useGT } from "gt-react";
import { backgroundCommandWaitAction } from "@t3tools/client-runtime/state/thread-execution";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2CommandLogPage,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { T, useMessages } from "gt-react";
import { useState, type ReactNode } from "react";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";

export function CommandTaskActions(props: {
  readonly environmentId: EnvironmentId;
  readonly task?: OrchestrationV2PendingBackgroundTask | undefined;
  readonly children?: ReactNode;
  readonly item: Extract<OrchestrationV2TurnItem, { type: "command_execution" }>;
}) {
  const { item, environmentId } = props;
  const gt = useGT();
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
      toastManager.add({ type: "error", title: message });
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
    <div className="space-y-2">
      {item.terminationReason ? (
        <p className="text-muted-foreground">{item.terminationReason}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {action ? (
          <Button
            size="sm"
            variant={action === "stop" ? "destructive" : "outline"}
            disabled={pending}
            onClick={() => void control(action)}
          >
            {action === "promote" ? (
              <T>Move to background</T>
            ) : (
              <T context="verb, stops background work">Stop</T>
            )}
          </Button>
        ) : null}
        {wait ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void control(wait.action)}
            disabled={pending}
          >
            {m(wait.label)}
          </Button>
        ) : null}
        {canReadHistory && page === null ? (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => void showPage()}>
            <T>Log history</T>
          </Button>
        ) : null}
        {page !== null ? (
          <>
            {page.before !== null ? (
              <Button
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={() => void showPage(page.before ?? undefined)}
              >
                <T>Earlier output</T>
              </Button>
            ) : null}
            <Button size="sm" variant="outline" disabled={pending} onClick={() => setPage(null)}>
              <T>Close log history</T>
            </Button>
          </>
        ) : null}
      </div>
      {page !== null ? (
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap">{page.text}</pre>
      ) : (
        props.children
      )}
    </div>
  );
}
