// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off - this source executes inside Pi, without Effect.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Task } from "./registry.ts";

export const KEEPALIVE_MESSAGE_TYPE = "t3-pi-background-bash-keepalive";
const PROCESS_HOLD_EVENT = "t3:process-holds:v1";
export const COMPLETION_TRIGGER_WIDGET = "t3:pi-bash-completion-trigger:v1";
export const COMPLETION_MESSAGE_TYPE = "t3-pi-background-bash";
const PRODUCER = "t3-pi-background-bash";
// A failed wake can leave no message_start to acknowledge the handoff.
export const COMPLETION_HANDOFF_MS = 30_000;

type ProcessHoldHost = {
  sessionId: string;
  set(producer: string, active: boolean): boolean;
};

export type KeepaliveControl = {
  keepaliveIdleSince?: number | undefined;
  completionWakesPaused?: boolean | undefined;
  keepaliveLastAttemptFailed?: boolean | undefined;
  processHoldHost?: ProcessHoldHost | undefined;
};

export function registerKeepaliveHooks(
  pi: Pick<ExtensionAPI, "on" | "events">,
  clock: KeepaliveState,
): void {
  pi.events?.on(PROCESS_HOLD_EVENT, (value) => {
    const host = value as Partial<ProcessHoldHost> | undefined;
    if (typeof host?.sessionId !== "string" || typeof host.set !== "function") return;
    clock.processHoldHost = { sessionId: host.sessionId, set: host.set };
    reportProcessHold(clock);
  });
  pi.on("message_start", ({ message }) => {
    if (message.role !== "custom" || message.customType !== COMPLETION_MESSAGE_TYPE) return;
    const details = message.details as { id?: string; token?: string } | undefined;
    const task = details?.id === undefined ? undefined : clock.tasks.get(details.id);
    if (task?.keepAliveUntil !== undefined && task.terminalToken === details?.token) {
      task.keepAliveUntil = undefined;
      reportProcessHold(clock);
    }
  });
  pi.on("agent_start", () => {
    // Preparation can fail after before_agent_start without a matching settlement.
    clock.keepaliveIdleSince = undefined;
    clock.keepaliveLastAttemptFailed = false;
  });
  pi.on("agent_end", (event, ctx) => {
    const last = event.messages.findLast((message) => message.role === "assistant");
    const aborted = ctx.signal?.aborted === true || last?.stopReason === "aborted";
    if (aborted) clock.completionWakesPaused = true;
    clock.keepaliveLastAttemptFailed = aborted || last?.stopReason === "error";
  });
  pi.on("agent_settled", (event) => {
    if (event.aborted) clock.completionWakesPaused = true;
    // Pi may emit several agent_end events while retrying. Only the last attempt matters.
    clock.keepaliveIdleSince =
      event.aborted || clock.keepaliveLastAttemptFailed ? undefined : performance.now();
  });
}

type KeepaliveState = KeepaliveControl & {
  ctx?:
    | (Pick<ExtensionContext, "mode" | "isIdle" | "hasPendingMessages"> & {
        sessionManager: Pick<ExtensionContext["sessionManager"], "getSessionId">;
      })
    | undefined;
  pi?: Pick<ExtensionAPI, "sendMessage"> | undefined;
  tasks: ReadonlyMap<
    string,
    Pick<
      Task,
      | "id"
      | "ownerSessionId"
      | "state"
      | "notified"
      | "killing"
      | "keepAlive"
      | "keepAliveUntil"
      | "terminalToken"
    >
  >;
};

export function reportProcessHold(state: KeepaliveState): boolean {
  const { ctx, processHoldHost: host } = state;
  if (
    host === undefined ||
    (ctx && (ctx.mode !== "rpc" || ctx.sessionManager.getSessionId() !== host.sessionId))
  )
    return false;
  const owner = host.sessionId;
  const active = [...state.tasks.values()].some(
    (task) =>
      task.ownerSessionId === owner &&
      task.keepAlive !== false &&
      (task.state === "running" || !task.notified || task.keepAliveUntil !== undefined),
  );
  return host.set(PRODUCER, active);
}
