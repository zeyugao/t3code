import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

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
