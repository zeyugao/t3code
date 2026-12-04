import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as AgentActivityRows from "./AgentActivityRows.ts";
import * as DesktopCompletionPresence from "./DesktopCompletionPresence.ts";
import { deliveryAttemptRetentionCutoff } from "./DeliveryAttempts.ts";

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
  // Older consumers requeued overlapping jobs and marked them desktopHeld.
  if (input.desktopHeld) return null;
  const completedAt = Option.getOrNull(DateTime.make(input.completedAt));
  if (completedAt === null) return null;
  if (
    yield* presence.overlapsDeliveryWindow(input.userId, input.queuedAt, {
      ...input,
      completedAt: DateTime.formatIso(completedAt),
    })
  )
    return null;
  // Republishing metadata may refresh updatedAt after the queue start has been pruned.
  if (
    completedAt.epochMilliseconds <
    deliveryAttemptRetentionCutoff(yield* DateTime.now).epochMilliseconds
  )
    return null;
  const state = yield* rows.getForUserThread({
    userId: input.userId,
    environmentId: input.environmentId,
    threadId: input.threadId,
    requireNotificationsEnabled: true,
    unseenCompletionAt: input.completedAt,
  });
  const alert = state && completionAlertForUser(state, input.userId);
  return alert?.completedAt === input.completedAt && !alert.seen ? state : null;
});
