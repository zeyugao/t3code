import {
  type RelayAgentActivityAggregateState,
  type RelayAgentActivityState,
  type RelayAgentAwarenessPreferences,
  type RelayDeliveryKind,
  type RelayDeliveryResult,
  RelayAgentActivityAggregateState as RelayAgentActivityAggregateStateSchema,
  RelayAgentAwarenessPreferences as RelayAgentAwarenessPreferencesSchema,
  RelayDeliveryKind as RelayDeliveryKindSchema,
} from "@t3tools/contracts/relay";
import { hashTelemetryId } from "@t3tools/shared/telemetryId";
import * as Arr from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Mac from "effect/crypto/Mac";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  isExpiredAgentActivityState,
  notificationForActivity,
  sanitizeAgentActivityAggregateState,
  sanitizeApnsNotificationPayload,
} from "./agentActivityPayloads.ts";
import { makeAggregateState, statusForPhase } from "./agentActivityAggregate.ts";
import * as Apns from "./ApnsClient.ts";
import {
  ApnsDeliveryJobLiveActivityAggregateMissing,
  ApnsDeliveryJobPushNotificationMissing,
  ApnsDeliveryJobQueuePayloadInvalid,
  type ApnsCompletionIdentity,
  type ApnsDeliveryJobPayload,
  type ApnsLiveActivityAlert,
  type ApnsNotificationPayload,
  SignedApnsDeliveryJob,
  verifySignedApnsDeliveryJob,
  type ApnsDeliveryJobVerificationError,
} from "./apnsDeliveryJobs.ts";
import * as AgentActivityRows from "./AgentActivityRows.ts";
import * as DesktopCompletionPresence from "./DesktopCompletionPresence.ts";
import {
  completionAlertDelaySeconds,
  completionAlertForUser,
  readCompletionDelivery,
} from "./completionAlerts.ts";
import * as DeliveryAttempts from "./DeliveryAttempts.ts";
import * as LiveActivities from "./LiveActivities.ts";
import * as RelayConfiguration from "../Config.ts";
import * as ApnsDeliveryQueue from "./ApnsDeliveryQueue.ts";
import { withSpanAttributes } from "../observability.ts";

import {
  alertForActivityRows,
  alertForAttentionTransition,
  alertForFirstResult,
  firstResultRows,
  alertForNewlyTerminal,
  attentionTransitionRows,
  terminalTransitionRows,
  alertForTerminalAggregate,
  rowPhasesChanged,
  shouldAlertForActivity,
} from "./agentActivityAlerts.ts";
const MIN_LIVE_ACTIVITY_UPDATE_INTERVAL_MS = 15_000;
const FRESHLY_ARMED_GRACE_MS = 2 * 60 * 1_000;
const PERMANENT_APNS_TOKEN_REASONS = new Set([
  "BadDeviceToken",
  "DeviceTokenNotForTopic",
  "Unregistered",
]);

type LiveActivityDeliveryKind = Extract<
  RelayDeliveryKind,
  "live_activity_update" | "live_activity_end"
>;

type ChosenLiveActivityDelivery =
  | {
      readonly kind: "live_activity_update";
      readonly token: string;
      readonly aggregate: RelayAgentActivityAggregateState;
      readonly alert: ApnsLiveActivityAlert | null;
    }
  | {
      readonly kind: "live_activity_end";
      readonly token: string;
      readonly aggregate: RelayAgentActivityAggregateState | null;
      readonly alert: ApnsLiveActivityAlert | null;
    };

type ChosenPushNotificationDelivery = {
  readonly kind: "push_notification";
  readonly token: string;
  readonly notification: ApnsNotificationPayload;
};

type ChosenDelivery = ChosenLiveActivityDelivery | ChosenPushNotificationDelivery;

export type ApnsDeliveryError =
  | ApnsDeliveryQueue.ApnsDeliveryQueueError
  | ApnsDeliveryJobVerificationError
  | ApnsDeliveryJobClaimInFlight
  | DeliveryAttempts.DeliveryAttemptRecordPersistenceError
  | AgentActivityRows.AgentActivityRowListPersistenceError
  | DesktopCompletionPresence.DesktopCompletionPresenceError
  | LiveActivities.LiveActivityTargetListPersistenceError
  | LiveActivities.LiveActivityDeliveryMarkPersistenceError;

export class ApnsDeliveryJobClaimInFlight extends Schema.TaggedError<ApnsDeliveryJobClaimInFlight>()(
  "ApnsDeliveryJobClaimInFlight",
  {
    sourceJobId: Schema.String,
  },
) {
  override get message(): string {
    return `APNs delivery job '${this.sourceJobId}' is already in flight`;
  }
}

export class ApnsDeliveryTransportError extends Schema.TaggedError<ApnsDeliveryTransportError>()(
  "ApnsDeliveryTransportError",
  {
    deviceId: Schema.String,
    kind: RelayDeliveryKindSchema,
    sourceJobId: Schema.NullOr(Schema.String),
    apnsErrorTag: Schema.Literals([
      "ApnsJwtEncodingError",
      "ApnsJwtSigningError",
      "ApnsHttpRequestError",
    ]),
    requestStage: Schema.NullOr(Schema.Literals(["send", "read-response"])),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `APNs ${this.kind} delivery failed for device ${this.deviceId}.`;
  }
}

const decodeRelayAgentActivityAggregateStateJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(RelayAgentActivityAggregateStateSchema),
);
const decodeRelayAgentAwarenessPreferencesJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(RelayAgentAwarenessPreferencesSchema),
);
const decodeSignedApnsDeliveryJob = Schema.decodeUnknownEffect(SignedApnsDeliveryJob);
const decodeSignedApnsDeliveryJobOption = Schema.decodeUnknownOption(SignedApnsDeliveryJob);

function parseAggregate(value: string | null): RelayAgentActivityAggregateState | null {
  if (!value) {
    return null;
  }
  return Option.getOrNull(decodeRelayAgentActivityAggregateStateJson(value));
}

function parsePreferences(value: string): RelayAgentAwarenessPreferences | null {
  return Option.getOrNull(decodeRelayAgentAwarenessPreferencesJson(value));
}

function aggregateNeedsAttention(aggregate: RelayAgentActivityAggregateState): boolean {
  return aggregate.activities.some(
    (row) => row.phase === "waiting_for_approval" || row.phase === "waiting_for_input",
  );
}

function shouldUpdateLiveActivity(input: {
  readonly previousAggregate: RelayAgentActivityAggregateState | null;
  readonly nextAggregate: RelayAgentActivityAggregateState;
  readonly lastDeliveryAt: string | null;
  readonly nowMs: number;
}): boolean {
  if (!input.previousAggregate) {
    return true;
  }
  if (JSON.stringify(input.previousAggregate) === JSON.stringify(input.nextAggregate)) {
    return false;
  }
  if (input.previousAggregate.activeCount !== input.nextAggregate.activeCount) {
    return true;
  }
  if (aggregateNeedsAttention(input.nextAggregate)) {
    return true;
  }
  // Phase and row changes may be the last update until the next transition.
  // Throttling them would leave the card showing a stale state indefinitely.
  if (rowPhasesChanged(input.previousAggregate, input.nextAggregate)) {
    return true;
  }
  const lastDeliveryAtMs =
    input.lastDeliveryAt === null
      ? null
      : Option.match(DateTime.make(input.lastDeliveryAt), {
          onNone: () => Number.NaN,
          onSome: (dt) => dt.epochMilliseconds,
        });
  return (
    lastDeliveryAtMs === null ||
    Number.isNaN(lastDeliveryAtMs) ||
    input.nowMs - lastDeliveryAtMs >= MIN_LIVE_ACTIVITY_UPDATE_INTERVAL_MS
  );
}

// Aggregate rows may belong to unrelated threads; fallback pushes use the published state.
function notificationForState(input: {
  readonly target: LiveActivities.TargetRow;
  readonly state?: RelayAgentActivityState | null;
  readonly nowMs: number;
  readonly deferred?: boolean;
}): ApnsNotificationPayload | null {
  const state = input.state;
  if (
    !state ||
    (!input.deferred && state.hiddenFromActivity) ||
    isExpiredAgentActivityState(state, input.nowMs)
  ) {
    return null;
  }
  const preferences = parsePreferences(input.target.preferences_json);
  if (!shouldAlertForActivity({ ...state, preferences, nowMs: input.nowMs })) return null;
  const completion = completionAlertForUser(state, input.target.user_id);
  if (
    input.deferred
      ? !completion || (completion.seen && !completion.holdWhileDesktopActive)
      : completion !== undefined
  )
    return null;
  return {
    ...notificationForActivity({ ...state, status: statusForPhase(state.phase) }),
    ...(completion ? { completionAt: completion.completedAt } : {}),
    ...(completion?.holdWhileDesktopActive ? { holdWhileDesktopActive: true as const } : {}),
  };
}

function isFreshlyArmed(target: LiveActivities.TargetRow, nowMs: number): boolean {
  const armedAt =
    target.remote_started_at && Option.getOrNull(DateTime.make(target.remote_started_at));
  return Boolean(armedAt && nowMs - armedAt.epochMilliseconds < FRESHLY_ARMED_GRACE_MS);
}

// Suppressed Live Activity updates must not fall back to alert pushes or unchanged replays would ring.
function chooseLiveActivityDelivery(input: {
  readonly target: LiveActivities.TargetRow;
  readonly aggregate: RelayAgentActivityAggregateState | null;
  readonly state?: RelayAgentActivityState | null;
  readonly nowMs: number;
  readonly replay?: boolean;
  readonly hasCompletionFallback: boolean;
}): ChosenLiveActivityDelivery | "suppressed" | null {
  const preferences = parsePreferences(input.target.preferences_json);
  if (preferences?.liveActivitiesEnabled === false) {
    return input.target.activity_push_token
      ? {
          kind: "live_activity_end",
          token: input.target.activity_push_token,
          aggregate: null,
          alert: null,
        }
      : null;
  }
  if (!input.target.activity_push_token) {
    return null;
  }
  if (input.aggregate === null) {
    // Registration replay can precede a new thread's first publish; preserve a freshly armed card until state arrives.
    if (!input.hasCompletionFallback && isFreshlyArmed(input.target, input.nowMs)) {
      return null;
    }
    return {
      kind: "live_activity_end",
      token: input.target.activity_push_token,
      aggregate: null,
      alert: null,
    };
  }
  const nextAggregate = input.aggregate;
  const previousAggregate = parseAggregate(input.target.last_aggregate_json);
  const { state } = input;
  // A completion can disappear from the aggregate on settle, but still needs its only alert route.
  return input.hasCompletionFallback ||
    shouldUpdateLiveActivity({
      previousAggregate,
      nextAggregate,
      lastDeliveryAt: input.target.last_live_activity_delivery_at,
      nowMs: input.nowMs,
    })
    ? {
        kind: "live_activity_update",
        token: input.target.activity_push_token,
        aggregate: nextAggregate,
        alert: input.replay
          ? null
          : (alertForAttentionTransition({
              previousAggregate,
              nextAggregate,
              preferences,
            }) ??
            alertForNewlyTerminal({
              previousAggregate,
              nextAggregate,
              preferences,
              nowMs: input.nowMs,
              includeUnobserved: true,
            }) ??
            (previousAggregate === null && state
              ? alertForFirstResult({
                  nextAggregate,
                  preferences,
                  nowMs: input.nowMs,
                  isPublished: (row) =>
                    row.environmentId === state.environmentId && row.threadId === state.threadId,
                })
              : null)),
      }
    : "suppressed";
}

function chooseDelivery(input: {
  readonly target: LiveActivities.TargetRow;
  readonly aggregate: RelayAgentActivityAggregateState | null;
  readonly state?: RelayAgentActivityState | null;
  readonly nowMs: number;
  readonly replay?: boolean;
  readonly hasCompletionFallback: boolean;
}): ChosenDelivery | null {
  const liveActivityDelivery = chooseLiveActivityDelivery(input);
  if (liveActivityDelivery === "suppressed") {
    return null;
  }
  if (liveActivityDelivery) {
    return liveActivityDelivery;
  }
  const notification = input.replay ? null : notificationForState(input);
  return notification && input.target.push_token
    ? {
        kind: "push_notification",
        token: input.target.push_token,
        notification,
      }
    : null;
}

function deliveryEvent(kind: LiveActivityDeliveryKind): Apns.ApnsLiveActivityEvent {
  switch (kind) {
    case "live_activity_update":
      return "update";
    case "live_activity_end":
      return "end";
  }
}

function isPermanentApnsTokenFailure(result: Apns.ApnsDeliveryResult): boolean {
  return (
    !result.ok &&
    (result.status === 410 ||
      (result.status === 400 &&
        result.reason !== undefined &&
        PERMANENT_APNS_TOKEN_REASONS.has(result.reason)))
  );
}

function duplicateJobResult(input: {
  readonly deviceId: string;
  readonly kind: RelayDeliveryKind;
}): RelayDeliveryResult {
  return {
    deviceId: input.deviceId,
    kind: input.kind,
    ok: true,
    apnsStatus: null,
    apnsReason: "Duplicate APNs delivery job skipped.",
    apnsId: null,
  };
}

function staleJobResult(input: {
  readonly deviceId: string;
  readonly kind: RelayDeliveryKind;
}): RelayDeliveryResult {
  return {
    deviceId: input.deviceId,
    kind: input.kind,
    ok: true,
    apnsStatus: null,
    apnsReason: "Stale APNs delivery job skipped.",
    apnsId: null,
  };
}

function deliveryAttemptOutcome(result: Apns.ApnsDeliveryResult) {
  return {
    ...(result.status === 0 ? {} : { apnsStatus: result.status }),
    ...(result.reason === undefined ? {} : { apnsReason: result.reason }),
    apnsId: result.apnsId,
    ...(result.status === 0 ? { transportError: result.reason ?? "APNs request failed." } : {}),
  };
}

const recoverApnsDeliveryTransportError = (
  input: {
    readonly deviceId: string;
    readonly kind: RelayDeliveryKind;
    readonly sourceJobId: string | null;
  },
  cause: Apns.ApnsError,
): Effect.Effect<Apns.ApnsDeliveryResult> => {
  const error = new ApnsDeliveryTransportError({
    deviceId: input.deviceId,
    kind: input.kind,
    sourceJobId: input.sourceJobId,
    apnsErrorTag: cause._tag,
    requestStage: cause._tag === "ApnsHttpRequestError" ? cause.stage : null,
    cause,
  });
  return Effect.logError(error.message).pipe(
    Effect.annotateLogs({
      error: Redacted.make(error, { label: error._tag }),
      "error.type": error._tag,
      "error.apns_error_tag": error.apnsErrorTag,
      ...(error.requestStage === null ? {} : { "error.request_stage": error.requestStage }),
      ...(error.stack === undefined ? {} : { "error.stack": error.stack }),
      "relay.mobile.device_id": error.deviceId,
      "relay.delivery.kind": error.kind,
      ...(error.sourceJobId === null ? {} : { "relay.delivery.job_id": error.sourceJobId }),
    }),
    Effect.as({
      ok: false,
      status: 0,
      reason: cause.message,
      apnsId: null,
    }),
  );
};

interface LiveActivityDeliveryTarget {
  readonly user_id: string;
  readonly device_id: string;
  readonly bundle_id?: string | null;
  readonly aps_environment?: "sandbox" | "production" | null;
}

// Bundle ids and APS environments vary by build; route per device to avoid DeviceTokenNotForTopic/BadDeviceToken.
function credentialsForTarget(
  credentials: RelayConfiguration.ApnsCredentials,
  target: LiveActivityDeliveryTarget,
): RelayConfiguration.ApnsCredentials {
  return {
    ...credentials,
    ...(target.bundle_id ? { bundleId: target.bundle_id } : {}),
    ...(target.aps_environment ? { environment: target.aps_environment } : {}),
  };
}

function expectedCurrentToken(input: {
  readonly target: LiveActivities.TargetRow;
  readonly kind: Exclude<RelayDeliveryKind, "live_activity_start">;
}): string | null {
  switch (input.kind) {
    case "live_activity_update":
    case "live_activity_end":
      return input.target.activity_push_token;
    case "push_notification":
      return input.target.push_token;
  }
}

interface SendLiveActivityDeliveryInputBase {
  readonly target: LiveActivityDeliveryTarget;
  readonly token: string;
  readonly sourceJobId: string;
  readonly completionFallback?: ApnsDeliveryJobPayload["completionFallback"];
  readonly queuedAt?: number;
}

export type SendLiveActivityDeliveryInput =
  | (SendLiveActivityDeliveryInputBase & {
      readonly kind: "live_activity_update";
      readonly aggregate: RelayAgentActivityAggregateState;
      readonly alert?: ApnsLiveActivityAlert | null;
    })
  | (SendLiveActivityDeliveryInputBase & {
      readonly kind: "live_activity_end";
      readonly aggregate: RelayAgentActivityAggregateState | null;
      readonly alert?: ApnsLiveActivityAlert | null;
    });

function makeLiveActivityDeliveryRequest(
  apns: Apns.ApnsClient["Service"],
  input: SendLiveActivityDeliveryInput,
  now: DateTime.DateTime,
) {
  const epochSeconds = Math.floor(now.epochMilliseconds / 1_000);
  const base = {
    token: input.token,
    nowEpochSeconds: epochSeconds,
    nowIso: DateTime.formatIso(now),
  };
  switch (input.kind) {
    case "live_activity_update":
      return {
        epochSeconds,
        iso: base.nowIso,
        request: apns.makeLiveActivityRequest({
          ...base,
          event: deliveryEvent(input.kind),
          state: input.aggregate,
          alert: input.alert ?? null,
        }),
      };
    case "live_activity_end":
      return {
        epochSeconds,
        iso: base.nowIso,
        request: apns.makeLiveActivityRequest({
          ...base,
          event: "end",
          state: input.aggregate,
          alert: input.alert ?? null,
        }),
      };
  }
}

export class ApnsDeliveries extends Context.Service<
  ApnsDeliveries,
  {
    readonly sendForTarget: (input: {
      readonly target: LiveActivities.TargetRow;
      readonly aggregate: RelayAgentActivityAggregateState | null;
      readonly state?: RelayAgentActivityState | null;
      readonly nowMs: number;
      readonly replay?: boolean;
    }) => Effect.Effect<RelayDeliveryResult | null, ApnsDeliveryError>;
    readonly sendLiveActivity: (
      input: SendLiveActivityDeliveryInput,
    ) => Effect.Effect<RelayDeliveryResult, ApnsDeliveryError>;
    readonly processSignedJob: (
      body: unknown,
    ) => Effect.Effect<RelayDeliveryResult, ApnsDeliveryError>;
    readonly processBatch: (
      stream: Stream.Stream<{ readonly body: unknown }>,
    ) => Effect.Effect<void, Arr.NonEmptyArray<ApnsDeliveryError>>;
    readonly sendPushNotification: (input: {
      readonly target: LiveActivityDeliveryTarget;
      readonly token: string;
      readonly sourceJobId: string;
      readonly notification: ApnsNotificationPayload;
      readonly queuedAt?: number;
    }) => Effect.Effect<RelayDeliveryResult, ApnsDeliveryError>;
  }
>()("t3code-relay/agentActivity/ApnsDeliveries") {}

const make = Effect.gen(function* () {
  const attempts = yield* DeliveryAttempts.DeliveryAttempts;
  const liveActivities = yield* LiveActivities.LiveActivities;
  const deliveryQueue = yield* ApnsDeliveryQueue.ApnsDeliveryQueue;
  const config = yield* RelayConfiguration.RelayConfiguration;
  const mac = yield* Mac.Mac;
  const apns = yield* Apns.ApnsClient;
  const activityRows = yield* AgentActivityRows.AgentActivityRows;
  const presence = yield* DesktopCompletionPresence.DesktopCompletionPresence;

  const currentCard = Effect.fnUntraced(function* (userId: string) {
    const now = yield* DateTime.now;
    return yield* activityRows.listForUser({ userId }).pipe(
      Effect.map((activeStates) =>
        makeAggregateState({
          activeStates,
          userId,
          terminalState: null,
          nowMs: now.epochMilliseconds,
        }),
      ),
      // Keep the card on persistence failures; a later sweep can retry.
      Effect.catch((error) =>
        Effect.logWarning("Content recheck failed; keeping the card", { error }).pipe(
          Effect.as(undefined),
        ),
      ),
    );
  });

  const currentAlertState = Effect.fnUntraced(function* (input: {
    readonly userId: string;
    readonly environmentId: string;
    readonly threadId: string;
    readonly phase: RelayAgentActivityAggregateState["activities"][number]["phase"];
    readonly updatedAt: string;
    readonly requireUnreadResult?: boolean;
  }) {
    return yield* activityRows
      .getForUserThread({
        userId: input.userId,
        environmentId: input.environmentId,
        threadId: input.threadId,
        requireNotificationsEnabled: true,
        ...(input.requireUnreadResult ? { requireUnreadResult: true } : {}),
      })
      .pipe(
        Effect.map((current) =>
          current !== null &&
          !current.hiddenFromActivity &&
          current.phase === input.phase &&
          current.updatedAt === input.updatedAt &&
          !completionAlertForUser(current, input.userId)
            ? current
            : null,
        ),
        // Fail closed: this recheck is what stops a transferred environment's
        // content from reaching the previous owner's devices.
        Effect.catchCause((cause) =>
          Effect.logWarning("agent-activity state recheck failed; skipping queued delivery", {
            cause,
            environmentId: input.environmentId,
            threadId: input.threadId,
          }).pipe(Effect.as(null)),
        ),
      );
  });

  const recheckAggregate = Effect.fnUntraced(function* (input: {
    readonly userId: string;
    readonly aggregate: RelayAgentActivityAggregateState;
    readonly deliveredAggregate: RelayAgentActivityAggregateState | null;
    readonly nowMs: number;
  }) {
    return yield* activityRows.listForUser({ userId: input.userId }).pipe(
      Effect.map((currentStates) => {
        const rowKey = (row: Pick<RelayAgentActivityState, "environmentId" | "threadId">) =>
          `${row.environmentId}\u0000${row.threadId}`;
        const currentByThread = new Map(currentStates.map((state) => [rowKey(state), state]));
        const matchingState = (row: RelayAgentActivityAggregateState["activities"][number]) => {
          const current = currentByThread.get(rowKey(row));
          return current &&
            !current.hiddenFromActivity &&
            current.phase === row.phase &&
            current.updatedAt === row.updatedAt &&
            Boolean(completionAlertForUser(current, input.userId)) ===
              Boolean(row.completionAlertHandledSeparately)
            ? current
            : null;
        };
        const queued = new Map<string, RelayAgentActivityState>();
        for (const row of input.aggregate.activities) {
          const state = matchingState(row);
          if (!state) return null;
          queued.set(rowKey(row), state);
        }
        if (!input.deliveredAggregate) return input.aggregate;
        // At the row cap, keep equally important rows already visible ahead of older queued rows.
        const delivered = new Map<string, RelayAgentActivityState>();
        for (const row of input.deliveredAggregate.activities) {
          const state = matchingState(row);
          if (state) delivered.set(rowKey(row), state);
        }
        const states = new Map([...delivered, ...queued]);
        return states.size === queued.size
          ? input.aggregate
          : makeAggregateState({
              activeStates: [...states.values()],
              userId: input.userId,
              terminalState: null,
              nowMs: input.nowMs,
            });
      }),
      Effect.catchCause((cause) =>
        Effect.logWarning("agent-activity aggregate recheck failed; skipping queued delivery", {
          cause,
          userId: input.userId,
        }).pipe(Effect.as(null)),
      ),
    );
  });

  const unreadCompletion = Effect.fnUntraced(function* (
    userId: string,
    completion: ApnsCompletionIdentity,
  ) {
    const current = yield* activityRows
      .getForUserThread({
        userId,
        environmentId: completion.environmentId,
        threadId: completion.threadId,
        requireNotificationsEnabled: true,
        unseenCompletionAt: completion.completedAt,
      })
      .pipe(Effect.orElseSucceed(() => null));
    const alert = current && completionAlertForUser(current, userId);
    return alert && alert.completedAt === completion.completedAt && !alert.seen ? current : null;
  });

  const currentNotification = Effect.fnUntraced(function* (input: {
    readonly userId: string;
    readonly notification: ApnsNotificationPayload;
  }) {
    if (input.notification.completionAt !== undefined) {
      return (yield* unreadCompletion(input.userId, {
        environmentId: input.notification.environmentId,
        threadId: input.notification.threadId,
        completedAt: input.notification.completionAt,
      }))
        ? { event: { kind: "run-ended", completedAt: input.notification.completionAt } as const }
        : null;
    }
    if (input.notification.phase === undefined || input.notification.updatedAt === undefined) {
      return {};
    }
    const state = yield* currentAlertState({
      userId: input.userId,
      environmentId: input.notification.environmentId,
      threadId: input.notification.threadId,
      phase: input.notification.phase,
      updatedAt: input.notification.updatedAt,
      requireUnreadResult: true,
    });
    return state ? { event: state.notificationEvent } : null;
  });

  const currentSignedJobTarget = Effect.fnUntraced(function* (input: {
    readonly target: LiveActivityDeliveryTarget;
    readonly kind: Exclude<RelayDeliveryKind, "live_activity_start">;
    readonly token: string;
  }) {
    return yield* liveActivities.listTargets({ userId: input.target.user_id }).pipe(
      Effect.map((targets) => {
        const currentTarget = targets.find((row) => row.device_id === input.target.device_id);
        return currentTarget &&
          expectedCurrentToken({ target: currentTarget, kind: input.kind }) === input.token
          ? currentTarget
          : null;
      }),
    );
  });

  const sendLiveActivity: ApnsDeliveries["Service"]["sendLiveActivity"] = Effect.fn(
    "relay.apns_deliveries.send_live_activity",
  )(function* (input) {
    if (!config.apns) {
      return {
        deviceId: input.target.device_id,
        kind: input.kind,
        ok: false,
        apnsStatus: null,
        apnsReason: "APNs is disabled for this relay.",
        apnsId: null,
      };
    }
    yield* Effect.annotateCurrentSpan({
      "relay.mobile.device_id": input.target.device_id,
      "relay.delivery.kind": input.kind,
      ...(input.sourceJobId ? { "relay.delivery.job_id": input.sourceJobId } : {}),
    });
    let deliveryTarget = input.target;
    const now = yield* DateTime.now;
    let aggregate =
      input.aggregate === null ? null : sanitizeAgentActivityAggregateState(input.aggregate);
    const recoverTransportError = (cause: Apns.ApnsError) =>
      recoverApnsDeliveryTransportError(
        {
          deviceId: input.target.device_id,
          kind: input.kind,
          sourceJobId: input.sourceJobId ?? null,
        },
        cause,
      );
    const claim = yield* attempts.claimSourceJob({
      userId: input.target.user_id,
      environmentId: null,
      threadId: null,
      deviceId: input.target.device_id,
      kind: input.kind,
      sourceJobId: input.sourceJobId,
      token: input.token,
    });
    if (claim === "completed") {
      return duplicateJobResult({ deviceId: input.target.device_id, kind: input.kind });
    }
    if (claim === "in_flight") {
      return yield* new ApnsDeliveryJobClaimInFlight({ sourceJobId: input.sourceJobId });
    }
    const currentTarget = yield* currentSignedJobTarget({
      target: input.target,
      kind: input.kind,
      token: input.token,
    });
    if (!currentTarget) {
      yield* attempts.completeSourceJob({
        sourceJobId: input.sourceJobId,
        apnsReason: "Stale APNs delivery job skipped.",
      });
      return staleJobResult({ deviceId: input.target.device_id, kind: input.kind });
    }
    deliveryTarget = currentTarget;
    const preferences = parsePreferences(currentTarget.preferences_json);
    const fallback = input.completionFallback;
    let kind = input.kind;
    const checkEnd =
      kind === "live_activity_end" &&
      aggregate === null &&
      preferences?.liveActivitiesEnabled !== false;
    if (checkEnd || fallback?.alertOnly) {
      // A delayed completion can outlive the card it was queued with. Keep newer work visible.
      const card =
        preferences?.liveActivitiesEnabled === false
          ? null
          : yield* currentCard(input.target.user_id);
      if (
        card === undefined ||
        (card && !fallback?.alertOnly) ||
        (!card && kind === "live_activity_update")
      ) {
        yield* attempts.completeSourceJob({
          sourceJobId: input.sourceJobId,
          apnsReason: "Stale APNs activity job skipped.",
        });
        return staleJobResult({ deviceId: input.target.device_id, kind });
      }
      if (card) {
        kind = "live_activity_update";
        aggregate = card;
      }
    } else if (aggregate !== null) {
      aggregate = yield* recheckAggregate({
        userId: input.target.user_id,
        aggregate,
        deliveredAggregate: input.completionFallback
          ? parseAggregate(currentTarget.last_aggregate_json)
          : null,
        nowMs: now.epochMilliseconds,
      });
      if (aggregate === null) {
        yield* attempts.completeSourceJob({
          sourceJobId: input.sourceJobId,
          apnsReason: "Stale agent activity state skipped.",
        });
        return staleJobResult({ deviceId: input.target.device_id, kind: input.kind });
      }
    }
    let alert: ApnsLiveActivityAlert | null = null;
    const queuedAlert = input.alert;
    if (queuedAlert && preferences?.notificationsEnabled && aggregate) {
      const transition = {
        previousAggregate: parseAggregate(currentTarget.last_aggregate_json),
        nextAggregate: aggregate,
        preferences,
      };
      const allowed = (rows: Iterable<RelayAgentActivityAggregateState["activities"][number]>) =>
        Effect.filter(
          rows,
          (row) =>
            currentAlertState({ ...row, userId: input.target.user_id }).pipe(Effect.map(Boolean)),
          { concurrency: 4 },
        );
      const attention = yield* allowed(attentionTransitionRows(transition));
      const candidates =
        attention.length > 0
          ? attention
          : yield* allowed(
              transition.previousAggregate === null
                ? firstResultRows({
                    ...transition,
                    nowMs: now.epochMilliseconds,
                    // The job names no thread, so its alert text identifies the published row.
                    isPublished: (row) => {
                      const rowAlert = alertForActivityRows([row]);
                      return (
                        rowAlert?.title === queuedAlert.title && rowAlert.body === queuedAlert.body
                      );
                    },
                  })
                : terminalTransitionRows({
                    ...transition,
                    nowMs: now.epochMilliseconds,
                    includeUnobserved: true,
                  }),
            );
      alert = alertForActivityRows(candidates);
    }
    let completionAlertId: string | undefined;
    if (!alert && fallback && preferences?.notificationsEnabled) {
      const current = fallback.holdWhileDesktopActive
        ? yield* readCompletionDelivery(activityRows, presence, {
            ...fallback,
            userId: input.target.user_id,
            queuedAt: input.queuedAt,
          })
        : yield* unreadCompletion(input.target.user_id, fallback);
      if (
        current &&
        shouldAlertForActivity({
          ...current,
          preferences,
          nowMs: now.epochMilliseconds,
        })
      ) {
        // Only a current card that will actually alert may claim the completion's deduplication key.
        const claim = yield* attempts.claimSourceJob({
          userId: input.target.user_id,
          environmentId: fallback.environmentId,
          threadId: fallback.threadId,
          deviceId: input.target.device_id,
          kind,
          sourceJobId: fallback.alertId,
          token: input.token,
        });
        if (claim === "claimed") {
          const { title, body } = notificationForActivity({
            ...current,
            status: statusForPhase(current.phase),
          });
          alert = { title, body };
          completionAlertId = fallback.alertId;
        }
      }
    }
    if (
      !alert &&
      (fallback?.desktopHeld || fallback?.alertOnly) &&
      kind === "live_activity_update"
    ) {
      yield* attempts.completeSourceJob({ sourceJobId: input.sourceJobId });
      return staleJobResult({ deviceId: input.target.device_id, kind: input.kind });
    }
    if (
      kind === "live_activity_end" &&
      aggregate === null &&
      fallback &&
      !alert &&
      preferences?.liveActivitiesEnabled !== false &&
      isFreshlyArmed(currentTarget, now.epochMilliseconds)
    ) {
      yield* attempts.completeSourceJob({
        sourceJobId: input.sourceJobId,
        apnsReason: "Quiet fallback end skipped during Live Activity arming.",
      });
      return staleJobResult({ deviceId: input.target.device_id, kind: input.kind });
    }
    const { epochSeconds, iso, request } = makeLiveActivityDeliveryRequest(
      apns,
      { ...input, kind, aggregate, alert } as SendLiveActivityDeliveryInput,
      now,
    );
    const result = yield* apns
      .sendLiveActivityRequest({
        credentials: credentialsForTarget(config.apns, deliveryTarget),
        request,
        issuedAtUnixSeconds: epochSeconds,
      })
      .pipe(
        Effect.catchTags({
          ApnsJwtEncodingError: recoverTransportError,
          ApnsJwtSigningError: recoverTransportError,
          ApnsHttpRequestError: recoverTransportError,
        }),
      );
    if (completionAlertId) {
      yield* attempts.completeSourceJob({
        sourceJobId: completionAlertId,
        ...deliveryAttemptOutcome(result),
      });
    }
    // An alert-only repaint must not acknowledge another thread's pending approval or failure.
    if (result.ok && !(fallback?.alertOnly && kind === "live_activity_update")) {
      yield* liveActivities.markDelivery({
        userId: input.target.user_id,
        deviceId: input.target.device_id,
        kind,
        aggregate,
        deliveredAt: iso,
      });
    } else if (!result.ok && isPermanentApnsTokenFailure(result)) {
      yield* liveActivities.invalidateDeliveryToken({
        userId: input.target.user_id,
        deviceId: input.target.device_id,
        kind,
        invalidatedAt: iso,
      });
    }
    yield* attempts.completeSourceJob({
      sourceJobId: input.sourceJobId,
      ...deliveryAttemptOutcome(result),
    });
    return {
      deviceId: input.target.device_id,
      kind,
      ok: result.ok,
      apnsStatus: result.status === 0 ? null : result.status,
      apnsReason: result.reason ?? null,
      apnsId: result.apnsId,
    };
  });

  const sendPushNotification: ApnsDeliveries["Service"]["sendPushNotification"] = Effect.fn(
    "relay.apns_deliveries.send_push_notification",
  )(function* (input) {
    if (!config.apns) {
      return {
        deviceId: input.target.device_id,
        kind: "push_notification",
        ok: false,
        apnsStatus: null,
        apnsReason: "APNs is disabled for this relay.",
        apnsId: null,
      };
    }
    yield* Effect.annotateCurrentSpan({
      "relay.mobile.device_id": input.target.device_id,
      "relay.delivery.kind": "push_notification",
      ...(input.sourceJobId ? { "relay.delivery.job_id": input.sourceJobId } : {}),
    });
    let deliveryTarget = input.target;
    const now = yield* DateTime.now;
    const epochSeconds = Math.floor(now.epochMilliseconds / 1_000);
    const notification = sanitizeApnsNotificationPayload(input.notification);
    const completionAt = notification.completionAt;
    const managedCompletion = notification.holdWhileDesktopActive && completionAt !== undefined;
    if (managedCompletion) {
      const delivery = yield* readCompletionDelivery(activityRows, presence, {
        ...notification,
        userId: input.target.user_id,
        completedAt: completionAt,
        queuedAt: input.queuedAt,
      });
      if (!delivery)
        return staleJobResult({ deviceId: input.target.device_id, kind: "push_notification" });
    }
    yield* Effect.annotateCurrentSpan({
      "relay.environment_id": notification.environmentId,
      "relay.thread_id": notification.threadId,
    });
    const recoverTransportError = (cause: Apns.ApnsError) =>
      recoverApnsDeliveryTransportError(
        {
          deviceId: input.target.device_id,
          kind: "push_notification",
          sourceJobId: input.sourceJobId ?? null,
        },
        cause,
      );
    const claim = yield* attempts.claimSourceJob({
      userId: input.target.user_id,
      environmentId: notification.environmentId,
      threadId: notification.threadId,
      deviceId: input.target.device_id,
      kind: "push_notification",
      sourceJobId: input.sourceJobId,
      token: input.token,
    });
    if (claim === "completed") {
      return duplicateJobResult({
        deviceId: input.target.device_id,
        kind: "push_notification",
      });
    }
    if (claim === "in_flight") {
      return yield* new ApnsDeliveryJobClaimInFlight({ sourceJobId: input.sourceJobId });
    }
    const currentTarget = yield* currentSignedJobTarget({
      target: input.target,
      kind: "push_notification",
      token: input.token,
    });
    if (!currentTarget) {
      yield* attempts.completeSourceJob({
        sourceJobId: input.sourceJobId,
        apnsReason: "Stale APNs delivery job skipped.",
      });
      return staleJobResult({
        deviceId: input.target.device_id,
        kind: "push_notification",
      });
    }
    const current = managedCompletion
      ? { event: { kind: "run-ended", completedAt: completionAt } as const }
      : yield* currentNotification({
          userId: input.target.user_id,
          notification,
        });
    if (!current) {
      yield* attempts.completeSourceJob({
        sourceJobId: input.sourceJobId,
        apnsReason: "Stale agent activity state skipped.",
      });
      return staleJobResult({
        deviceId: input.target.device_id,
        kind: "push_notification",
      });
    }
    deliveryTarget = currentTarget;
    const preferences = parsePreferences(currentTarget.preferences_json);
    const alertAllowed =
      notification.phase !== undefined && notification.updatedAt !== undefined
        ? shouldAlertForActivity({
            ...notification,
            phase: notification.phase,
            updatedAt: notification.updatedAt,
            preferences,
            nowMs: now.epochMilliseconds,
          })
        : preferences?.notificationsEnabled === true;
    if (!alertAllowed) {
      yield* attempts.completeSourceJob({
        sourceJobId: input.sourceJobId,
        apnsReason: "Notification is disabled or no longer fresh.",
      });
      return staleJobResult({ deviceId: input.target.device_id, kind: "push_notification" });
    }
    const result = yield* apns
      .sendPushNotificationRequest({
        credentials: credentialsForTarget(config.apns, deliveryTarget),
        request: apns.makePushNotificationRequest({
          token: input.token,
          notification,
          ...(current.event
            ? {
                reconciliation: {
                  notificationEvent: current.event,
                  recipientHash: hashTelemetryId(input.target.user_id),
                },
              }
            : {}),
        }),
        issuedAtUnixSeconds: epochSeconds,
      })
      .pipe(
        Effect.catchTags({
          ApnsJwtEncodingError: recoverTransportError,
          ApnsJwtSigningError: recoverTransportError,
          ApnsHttpRequestError: recoverTransportError,
        }),
      );
    if (isPermanentApnsTokenFailure(result)) {
      yield* liveActivities.invalidateDeliveryToken({
        userId: input.target.user_id,
        deviceId: input.target.device_id,
        kind: "push_notification",
        invalidatedAt: DateTime.formatIso(now),
      });
    }
    yield* attempts.completeSourceJob({
      sourceJobId: input.sourceJobId,
      ...deliveryAttemptOutcome(result),
    });
    return {
      deviceId: input.target.device_id,
      kind: "push_notification" as const,
      ok: result.ok,
      apnsStatus: result.status === 0 ? null : result.status,
      apnsReason: result.reason ?? null,
      apnsId: result.apnsId,
    };
  });

  const processSignedJob: ApnsDeliveries["Service"]["processSignedJob"] = Effect.fn(
    "relay.apns_deliveries.process_signed_job",
  )(function* (body) {
    const signedJob = yield* decodeSignedApnsDeliveryJob(body).pipe(
      Effect.mapError(
        (cause) =>
          new ApnsDeliveryJobQueuePayloadInvalid({
            receivedType: Array.isArray(body) ? "array" : body === null ? "null" : typeof body,
            cause,
          }),
      ),
    );
    const now = yield* DateTime.now;
    const payload = yield* verifySignedApnsDeliveryJob({
      secret: config.apnsDeliveryJobSigningSecret,
      job: signedJob,
      nowMs: now.epochMilliseconds,
    }).pipe(Effect.provideService(Mac.Mac, mac));
    const queuedAt = DateTime.makeUnsafe(payload.createdAt).epochMilliseconds;
    yield* Effect.annotateCurrentSpan({
      "relay.mobile.device_id": payload.target.deviceId,
      "relay.delivery.kind": payload.kind,
      "relay.delivery.job_id": payload.jobId,
    });
    return yield* Effect.suspend(() => {
      switch (payload.kind) {
        case "live_activity_update":
          if (payload.aggregate === null) {
            return Effect.fail(
              new ApnsDeliveryJobLiveActivityAggregateMissing({
                jobId: payload.jobId,
                kind: payload.kind,
                userId: payload.target.userId,
                deviceId: payload.target.deviceId,
              }),
            );
          }
          return sendLiveActivity({
            target: {
              user_id: payload.target.userId,
              device_id: payload.target.deviceId,
              bundle_id: payload.target.bundleId ?? null,
              aps_environment: payload.target.apsEnvironment ?? null,
            },
            token: payload.target.token,
            sourceJobId: payload.jobId,
            kind: payload.kind,
            aggregate: payload.aggregate,
            alert: payload.alert ?? null,
            completionFallback: payload.completionFallback,
            queuedAt,
          });
        case "live_activity_end":
          return sendLiveActivity({
            target: {
              user_id: payload.target.userId,
              device_id: payload.target.deviceId,
              bundle_id: payload.target.bundleId ?? null,
              aps_environment: payload.target.apsEnvironment ?? null,
            },
            token: payload.target.token,
            sourceJobId: payload.jobId,
            kind: payload.kind,
            aggregate: payload.aggregate,
            alert: payload.alert ?? null,
            completionFallback: payload.completionFallback,
            queuedAt,
          });
        case "push_notification":
          if (payload.notification === null) {
            return Effect.fail(
              new ApnsDeliveryJobPushNotificationMissing({
                jobId: payload.jobId,
                userId: payload.target.userId,
                deviceId: payload.target.deviceId,
              }),
            );
          }
          return sendPushNotification({
            target: {
              user_id: payload.target.userId,
              device_id: payload.target.deviceId,
              bundle_id: payload.target.bundleId ?? null,
              aps_environment: payload.target.apsEnvironment ?? null,
            },
            token: payload.target.token,
            sourceJobId: payload.jobId,
            notification: payload.notification,
            queuedAt,
          });
      }
    }).pipe(withSpanAttributes({ "user.id": payload.target.userId }));
  });

  const processBatch: ApnsDeliveries["Service"]["processBatch"] = Effect.fn(
    "relay.apn_delivery_queue.process_batch",
  )(function* (stream) {
    const messages = yield* Stream.runCollect(stream);
    const groups = Arr.groupBy(messages, (message) => {
      const job = decodeSignedApnsDeliveryJobOption(message.body);
      return Option.isSome(job)
        ? JSON.stringify([job.value.payload.target.userId, job.value.payload.target.deviceId])
        : "";
    });
    // Finish other devices before surfacing failures so their in-flight sends aren't cancelled.
    yield* Effect.validate(
      Object.values(groups),
      (group) =>
        Effect.forEach(
          group,
          (message) =>
            processSignedJob(message.body).pipe(
              Effect.withSpan("relay.apn_delivery_queue.process_message"),
            ),
          { discard: true },
        ),
      { concurrency: 10, discard: true },
    );
  });

  return ApnsDeliveries.of({
    sendLiveActivity,
    sendPushNotification,
    processSignedJob,
    processBatch,
    sendForTarget: Effect.fnUntraced(function* (input) {
      if (!config.apns) return null;
      const completion = input.state && completionAlertForUser(input.state, input.target.user_id);
      const pending =
        completion && !input.replay && notificationForState({ ...input, deferred: true });
      const deferred =
        pending && input.target.push_token
          ? yield* deliveryQueue.enqueuePushNotification({
              userId: input.target.user_id,
              deviceId: input.target.device_id,
              token: input.target.push_token,
              bundleId: input.target.bundle_id,
              apsEnvironment: input.target.aps_environment,
              notification: pending,
              delaySeconds: completionAlertDelaySeconds(completion.deliverAfter, input.nowMs),
            })
          : null;
      // Live Activity-only iPhones have no ordinary token. Use the card's alert even if the result settled out of the aggregate.
      const fallback =
        pending &&
        pending.completionAt &&
        !input.target.push_token &&
        input.target.activity_push_token
          ? {
              environmentId: pending.environmentId,
              threadId: pending.threadId,
              completedAt: pending.completionAt,
              ...(pending.holdWhileDesktopActive ? { holdWhileDesktopActive: true as const } : {}),
            }
          : null;
      const delivery = chooseDelivery({ ...input, hasCompletionFallback: fallback !== null });
      if (!delivery) return deferred;
      if (delivery.kind === "push_notification") {
        const result = yield* deliveryQueue.enqueuePushNotification({
          userId: input.target.user_id,
          deviceId: input.target.device_id,
          token: delivery.token,
          bundleId: input.target.bundle_id,
          apsEnvironment: input.target.aps_environment,
          notification: delivery.notification,
        });
        return result;
      }
      const notification = input.replay ? null : notificationForState(input);
      // Use the end alert only when no companion notification will ring, preserving feedback for Live-Activity-only users.
      const alert = input.replay
        ? null
        : delivery.kind === "live_activity_end"
          ? notification && input.target.push_token
            ? null
            : alertForTerminalAggregate({
                aggregate: delivery.aggregate,
                preferences: parsePreferences(input.target.preferences_json),
              })
          : delivery.alert;
      const card = {
        userId: input.target.user_id,
        deviceId: input.target.device_id,
        kind: delivery.kind,
        token: delivery.token,
        bundleId: input.target.bundle_id,
        apsEnvironment: input.target.aps_environment,
        aggregate: delivery.aggregate,
      };
      const fallbackDelay =
        fallback?.holdWhileDesktopActive && completion
          ? completionAlertDelaySeconds(completion.deliverAfter, input.nowMs)
          : 0;
      // Ending consumes the only token. Updates can repaint now and ring separately later.
      const splitAlert = fallbackDelay > 0 && delivery.kind === "live_activity_update";
      if (splitAlert) yield* deliveryQueue.enqueueLiveActivity({ ...card, alert });
      const result = yield* deliveryQueue.enqueueLiveActivity({
        ...card,
        alert: splitAlert ? null : alert,
        completionFallback:
          fallback && fallbackDelay > 0
            ? { ...fallback, alertOnly: true }
            : (fallback ?? undefined),
        ...(fallbackDelay > 0 ? { delaySeconds: fallbackDelay } : {}),
      });
      if (delivery.kind === "live_activity_end" && notification && input.target.push_token) {
        yield* deliveryQueue.enqueuePushNotification({
          userId: input.target.user_id,
          deviceId: input.target.device_id,
          token: input.target.push_token,
          bundleId: input.target.bundle_id,
          apsEnvironment: input.target.aps_environment,
          notification,
        });
      }
      return result;
    }),
  });
});

export const layer = Layer.effect(ApnsDeliveries, make);
