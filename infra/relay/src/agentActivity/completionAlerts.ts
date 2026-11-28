import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AgentActivityRows from "./AgentActivityRows.ts";
import * as DesktopCompletionPresence from "./DesktopCompletionPresence.ts";

export function sendMobileDeliveryJob(
  queue: Cloudflare.Queues.WriteQueueClient,
  body: unknown,
  delaySeconds?: number,
) {
  if (!delaySeconds) return queue.send(body);
  // The worker binding supports per-message delays; Alchemy's generic send options do not.
  return queue.raw.pipe(
    Effect.flatMap((binding) =>
      Effect.tryPromise({
        try: () => binding.send(body, { delaySeconds }),
        catch: (cause) =>
          new Cloudflare.Queues.SendError({
            message: "Failed to enqueue delayed mobile alert",
            cause,
          }),
      }),
    ),
  );
}

export function completionAlertForUser(state: RelayAgentActivityState, userId: string) {
  const alert = state.mobileCompletionAlert;
  return state.phase === "completed" && alert?.userId === userId ? alert : undefined;
}

export function completionAlertDelaySeconds(deliverAfter: string, nowMs: number): number {
  const deadline = Option.getOrNull(DateTime.make(deliverAfter));
  return deadline === null
    ? 0
    : Math.min(30, Math.max(0, Math.ceil((deadline.epochMilliseconds - nowMs) / 1_000)));
}

export const readCompletionDelivery = Effect.fn("relay.completion_alert.read_delivery")(function* (
  rows: AgentActivityRows.AgentActivityRows["Service"],
  presence: DesktopCompletionPresence.DesktopCompletionPresence["Service"],
  input: {
    readonly userId: string;
    readonly environmentId: string;
    readonly threadId: string;
    readonly completedAt: string;
    readonly queuedAt?: number | undefined;
    readonly desktopHeld?: true | undefined;
  },
) {
  const delaySeconds = yield* presence.delaySeconds(input.userId, input.queuedAt);
  // A lease can expire before a consumer picks up the first job.
  const desktopHeld = input.desktopHeld === true || delaySeconds !== null;
  const state = yield* rows.getForUserThread({
    userId: input.userId,
    environmentId: input.environmentId,
    threadId: input.threadId,
    requireNotificationsEnabled: true,
    ...(desktopHeld ? { unseenCompletionAt: input.completedAt } : {}),
  });
  const alert = state && completionAlertForUser(state, input.userId);
  if (!state || !alert || alert.completedAt !== input.completedAt || (desktopHeld && alert.seen))
    return null;
  return { state, delaySeconds: delaySeconds || null, desktopHeld };
});
