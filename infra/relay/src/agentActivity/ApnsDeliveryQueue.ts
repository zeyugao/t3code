import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { stableStringify } from "@t3tools/shared/relaySigning";

import {
  RelayDeliveryKind as RelayDeliveryKindSchema,
  type RelayDeliveryResult,
} from "@t3tools/contracts/relay";

import {
  sanitizeAgentActivityAggregateState,
  sanitizeApnsNotificationPayload,
} from "./agentActivityPayloads.ts";
import {
  expiresAtForJob,
  makeApnsDeliveryJobPayload,
  signApnsDeliveryJob,
  type ApnsDeliveryJobPayload,
  type SignedApnsDeliveryJob,
  type ApnsCompletionIdentity,
} from "./apnsDeliveryJobs.ts";
import * as RelayConfiguration from "../Config.ts";
import { sendMobileDeliveryJob } from "./completionAlerts.ts";
import * as DesktopCompletionPresence from "./DesktopCompletionPresence.ts";

export class ApnsDeliveryQueueSendError extends Schema.TaggedError<ApnsDeliveryQueueSendError>()(
  "ApnsDeliveryQueueSendError",
  {
    operation: Schema.Literals(["generate-job-id", "send"]),
    jobId: Schema.NullOr(Schema.String),
    kind: RelayDeliveryKindSchema,
    userId: Schema.String,
    deviceId: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to enqueue APNs ${this.kind.replaceAll("_", " ")} delivery during ${this.operation} for device ${this.deviceId}.`;
  }
}

export type ApnsDeliveryQueueError = ApnsDeliveryQueueSendError;

export class ApnsDeliveryQueueSender extends Context.Service<
  ApnsDeliveryQueueSender,
  {
    readonly send: (
      body: SignedApnsDeliveryJob,
      delaySeconds?: number,
    ) => Effect.Effect<void, Cloudflare.Queues.SendError>;
  }
>()("t3code-relay/agentActivity/ApnsDeliveryQueue/ApnsDeliveryQueueSender") {}

export class ApnsDeliveryQueue extends Context.Service<
  ApnsDeliveryQueue,
  {
    readonly enqueueLiveActivity: (input: {
      readonly kind: ApnsDeliveryJobPayload["kind"];
      readonly userId: string;
      readonly deviceId: string;
      readonly token: string;
      readonly bundleId?: string | null;
      readonly apsEnvironment?: "sandbox" | "production" | null;
      readonly aggregate: ApnsDeliveryJobPayload["aggregate"];
      readonly alert?: ApnsDeliveryJobPayload["alert"];
      readonly completionFallback?: ApnsCompletionIdentity | undefined;
      readonly delaySeconds?: number;
    }) => Effect.Effect<RelayDeliveryResult, ApnsDeliveryQueueError>;
    readonly enqueuePushNotification: (input: {
      readonly userId: string;
      readonly deviceId: string;
      readonly token: string;
      readonly bundleId?: string | null;
      readonly apsEnvironment?: "sandbox" | "production" | null;
      readonly notification: NonNullable<ApnsDeliveryJobPayload["notification"]>;
      readonly delaySeconds?: number;
    }) => Effect.Effect<RelayDeliveryResult, ApnsDeliveryQueueError>;
  }
>()("t3code-relay/agentActivity/ApnsDeliveryQueue") {}

const make = Effect.gen(function* () {
  const sender = yield* ApnsDeliveryQueueSender;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const config = yield* RelayConfiguration.RelayConfiguration;
  const mac = yield* Mac.Mac;
  const presence = yield* DesktopCompletionPresence.DesktopCompletionPresence;
  const completionJobId = (
    kind: string,
    userId: string,
    deviceId: string,
    completion: ApnsCompletionIdentity,
  ) =>
    digest
      .digest(
        Digest.sha256,
        new TextEncoder().encode(
          stableStringify([
            kind,
            userId,
            deviceId,
            completion.environmentId,
            completion.threadId,
            completion.completedAt,
          ]),
        ),
      )
      .pipe(Effect.map(Hex.encode));

  return ApnsDeliveryQueue.of({
    enqueueLiveActivity: Effect.fn("relay.apns_delivery_queue.enqueue_live_activity")(
      function* (input) {
        yield* Effect.annotateCurrentSpan({
          "relay.mobile.device_id": input.deviceId,
          "relay.delivery.kind": input.kind,
        });
        const now = yield* DateTime.now;
        const fallback = input.completionFallback;
        const [jobId, completionFallback] = yield* Effect.all([
          random.uuidV4(),
          fallback
            ? completionJobId(
                "live-activity-completion",
                input.userId,
                input.deviceId,
                fallback,
              ).pipe(Effect.map((alertId) => ({ ...fallback, alertId })))
            : Effect.undefined,
        ]).pipe(
          Effect.mapError(
            (cause) =>
              new ApnsDeliveryQueueSendError({
                operation: "generate-job-id",
                jobId: null,
                kind: input.kind,
                userId: input.userId,
                deviceId: input.deviceId,
                cause,
              }),
          ),
        );
        yield* Effect.annotateCurrentSpan({ "relay.delivery.job_id": jobId });
        const payload = makeApnsDeliveryJobPayload({
          ...input,
          completionFallback,
          aggregate:
            input.aggregate === null ? null : sanitizeAgentActivityAggregateState(input.aggregate),
          jobId,
          createdAt: DateTime.formatIso(now),
          expiresAt: expiresAtForJob(now.epochMilliseconds),
        });
        const signed = yield* signApnsDeliveryJob({
          secret: config.apnsDeliveryJobSigningSecret,
          payload,
        }).pipe(Effect.provideService(Mac.Mac, mac));
        yield* (
          fallback?.holdWhileDesktopActive
            ? presence.recordCompletionEnqueue({ ...fallback, userId: input.userId, queuedAt: now })
            : Effect.void
        ).pipe(
          Effect.andThen(sender.send(signed, input.delaySeconds)),
          Effect.mapError(
            (cause) =>
              new ApnsDeliveryQueueSendError({
                operation: "send",
                jobId,
                kind: input.kind,
                userId: input.userId,
                deviceId: input.deviceId,
                cause,
              }),
          ),
        );
        return {
          deviceId: input.deviceId,
          kind: input.kind,
          ok: true,
          queued: true,
          apnsStatus: null,
          apnsReason: null,
          apnsId: null,
        };
      },
    ),
    enqueuePushNotification: Effect.fn("relay.apns_delivery_queue.enqueue_push_notification")(
      function* (input) {
        yield* Effect.annotateCurrentSpan({
          "relay.mobile.device_id": input.deviceId,
          "relay.delivery.kind": "push_notification",
          "relay.environment_id": input.notification.environmentId,
          "relay.thread_id": input.notification.threadId,
        });
        const now = yield* DateTime.now;
        const jobId = yield* (
          input.notification.completionAt !== undefined
            ? completionJobId("mobile-completion", input.userId, input.deviceId, {
                environmentId: input.notification.environmentId,
                threadId: input.notification.threadId,
                completedAt: input.notification.completionAt,
              })
            : random.uuidV4()
        ).pipe(
          Effect.mapError(
            (cause) =>
              new ApnsDeliveryQueueSendError({
                operation: "generate-job-id",
                jobId: null,
                kind: "push_notification",
                userId: input.userId,
                deviceId: input.deviceId,
                cause,
              }),
          ),
        );
        yield* Effect.annotateCurrentSpan({ "relay.delivery.job_id": jobId });
        const payload = makeApnsDeliveryJobPayload({
          kind: "push_notification",
          userId: input.userId,
          deviceId: input.deviceId,
          token: input.token,
          bundleId: input.bundleId,
          apsEnvironment: input.apsEnvironment,
          aggregate: null,
          notification: sanitizeApnsNotificationPayload(input.notification),
          jobId,
          createdAt: DateTime.formatIso(now),
          expiresAt: expiresAtForJob(now.epochMilliseconds),
        });
        const signed = yield* signApnsDeliveryJob({
          secret: config.apnsDeliveryJobSigningSecret,
          payload,
        }).pipe(Effect.provideService(Mac.Mac, mac));
        const completedAt = input.notification.completionAt;
        yield* (
          input.notification.holdWhileDesktopActive && completedAt !== undefined
            ? presence.recordCompletionEnqueue({
                ...input.notification,
                completedAt,
                userId: input.userId,
                queuedAt: now,
              })
            : Effect.void
        ).pipe(
          Effect.andThen(sender.send(signed, input.delaySeconds)),
          Effect.mapError(
            (cause) =>
              new ApnsDeliveryQueueSendError({
                operation: "send",
                jobId,
                kind: "push_notification",
                userId: input.userId,
                deviceId: input.deviceId,
                cause,
              }),
          ),
        );
        return {
          deviceId: input.deviceId,
          kind: "push_notification" as const,
          ok: true,
          queued: true,
          apnsStatus: null,
          apnsReason: null,
          apnsId: null,
        };
      },
    ),
  });
});

export const layer = Layer.effect(ApnsDeliveryQueue, make);

export const layerCloudflareQueues = (
  sender: Cloudflare.Queues.WriteQueueClient,
  alchemyRuntimeContext: Alchemy.BaseRuntimeContext,
) =>
  layer.pipe(
    Layer.provide(
      Layer.succeed(
        ApnsDeliveryQueueSender,
        ApnsDeliveryQueueSender.of({
          send: Effect.fn("ApnsDeliveryQueueSender.send")(
            function* (body, delaySeconds) {
              return yield* sendMobileDeliveryJob(sender, body, delaySeconds);
            },
            Effect.provideService(Alchemy.RuntimeContext, alchemyRuntimeContext),
          ),
        }),
      ),
    ),
  );
