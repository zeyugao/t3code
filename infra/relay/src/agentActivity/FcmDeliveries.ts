import { and, eq } from "drizzle-orm";
import {
  RelayAgentActivityState,
  RelayAgentActivityAggregateState,
  RelayAgentAwarenessPreferences,
  type RelayAgentNotificationItem,
  type RelayDeliveryResult,
} from "@t3tools/contracts/relay";
import * as Digest from "effect/crypto/Digest";
import type * as PlatformError from "effect/PlatformError";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as RelayConfiguration from "../Config.ts";
import * as RelayDb from "../db.ts";
import { relayMobileDevices } from "../persistence/schema.ts";
import * as EnvironmentLinks from "../environments/EnvironmentLinks.ts";
import * as AgentActivityRows from "./AgentActivityRows.ts";
import * as DesktopCompletionPresence from "./DesktopCompletionPresence.ts";
import * as LiveActivities from "./LiveActivities.ts";
import * as FcmDeliveryQueueSender from "./FcmDeliveryQueueSender.ts";
import * as FcmClient from "./FcmClient.ts";
import {
  completionAlertDelaySeconds,
  completionAlertForUser,
  readCompletionDelivery,
} from "./completionAlerts.ts";
import { androidActivityData, androidRecipientData, fitFcmData } from "./fcmPayloads.ts";
import { makeAggregateState, statusForPhase } from "./agentActivityAggregate.ts";
import {
  isExpiredAgentActivityState,
  notificationForActivity,
  truncateText,
} from "./agentActivityPayloads.ts";
import {
  alertForActivityRows,
  attentionTransitionRows,
  terminalTransitionRows,
  shouldAlertForActivity,
} from "./agentActivityAlerts.ts";

export const FcmDeliveryJob = Schema.Struct({
  userId: Schema.String,
  deviceId: Schema.String,
  token: Schema.String,
  state: Schema.NullOr(RelayAgentActivityState),
  queuedAt: Schema.Number,
  replay: Schema.optional(Schema.Boolean),
  completionOnly: Schema.optionalKey(Schema.Literal(true)),
  desktopHeld: Schema.optionalKey(Schema.Literal(true)),
});
export type FcmDeliveryJob = typeof FcmDeliveryJob.Type;
// An old consumer ignores unknown fields, but cannot read an enveloped job as an immediate alert.
export const FcmDeliveryMessage = Schema.Struct({ activity: FcmDeliveryJob });
export type FcmDeliveryMessage = typeof FcmDeliveryMessage.Type;

const decodePreferences = Schema.decodeUnknownOption(
  Schema.fromJsonString(RelayAgentAwarenessPreferences),
);
const decodePreviousActivity = Schema.decodeUnknownOption(
  Schema.fromJsonString(RelayAgentActivityAggregateState),
);

function androidNotificationItem(
  row: RelayAgentActivityAggregateState["activities"][number],
  grouped: boolean,
): RelayAgentNotificationItem {
  const notification = notificationForActivity(row);
  return {
    environmentId: row.environmentId,
    threadId: row.threadId,
    phase: row.phase,
    ...(row.notificationEvent ? { event: row.notificationEvent } : {}),
    title: grouped ? truncateText(notification.title, 48) : notification.title,
    body: grouped ? truncateText(notification.body, 48) : notification.body,
  };
}

function androidAlertItems(
  rows: ReadonlyArray<RelayAgentActivityAggregateState["activities"][number]>,
) {
  return rows.some((row) => row.notificationEvent)
    ? {
        alert_items: JSON.stringify(
          rows.map((row) => androidNotificationItem(row, rows.length > 1)),
        ),
      }
    : {};
}

export class FcmDeliveryError extends Schema.TaggedError<FcmDeliveryError>()("FcmDeliveryError", {
  operation: Schema.Literals(["enqueue", "invalidate-token"]),
  cause: Schema.Defect(),
}) {
  override get message() {
    return `Failed to ${this.operation} Android notification delivery.`;
  }
}

export function androidAlertForState(
  state: RelayAgentActivityState,
  preferences: RelayAgentAwarenessPreferences,
  nowMs: number,
  alertIdentityAt = state.updatedAt,
) {
  if (!shouldAlertForActivity({ ...state, preferences, nowMs })) return null;
  const row = { ...state, status: statusForPhase(state.phase) };
  const notification = notificationForActivity(row);
  return {
    alert_id: JSON.stringify([
      state.environmentId,
      state.threadId,
      state.phase,
      state.notificationEvent ?? alertIdentityAt,
    ]),
    alert_group: JSON.stringify([state.environmentId, state.threadId]),
    alert_title: notification.title,
    alert_body: notification.body,
    alert_path: notification.deepLink,
    ...androidAlertItems([row]),
  };
}

export function androidAlertForAggregate(input: {
  readonly previousAggregate: Pick<RelayAgentActivityAggregateState, "activities">;
  readonly nextAggregate: RelayAgentActivityAggregateState;
  readonly preferences: RelayAgentAwarenessPreferences;
  readonly nowMs: number;
  readonly suppressedRows?: ReadonlySet<RelayAgentActivityAggregateState["activities"][number]>;
}) {
  if (!input.preferences.notificationsEnabled) return null;
  const transition = { ...input, compareNotificationEvents: true };
  const attention = attentionTransitionRows(transition);
  const candidates =
    attention.length > 0
      ? attention
      : terminalTransitionRows({ ...transition, includeUnobserved: true });
  const activities = candidates.filter((row) => !input.suppressedRows?.has(row));
  const first = activities[0];
  const alert = alertForActivityRows(activities);
  if (!first || !alert) return null;
  const rowIdentity = (row: typeof first) => [
    row.environmentId,
    row.threadId,
    row.phase,
    row.notificationEvent ?? row.updatedAt,
  ];
  const alertId = JSON.stringify(
    candidates.length === 1
      ? rowIdentity(candidates[0]!)
      : candidates
          .map(rowIdentity)
          .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );
  if (activities.length === 1) {
    const notification = notificationForActivity(first);
    return {
      alert_id: alertId,
      alert_group: JSON.stringify([first.environmentId, first.threadId]),
      alert_title: notification.title,
      alert_body: notification.body,
      alert_path: notification.deepLink,
      ...androidAlertItems(activities),
    };
  }
  return {
    // Stable group IDs let the native handler deduplicate across jobs, retries, and row orders.
    alert_id: alertId,
    alert_title: alert.title,
    alert_body: alert.body,
    // Target the overview so one visible thread cannot suppress other threads' alerts.
    alert_path: "/",
    ...androidAlertItems(activities),
  };
}

// Most Android devices have both alerts and the ongoing card turned off. Processing such a job
// would only re-read the device and stop, so skip it unless it must clear a card or replay.
function showsNothing(input: {
  readonly target: LiveActivities.TargetRow;
  readonly state: RelayAgentActivityState | null;
  readonly replay?: boolean;
}) {
  return Option.match(decodePreferences(input.target.preferences_json), {
    onNone: () => true,
    onSome: (preferences) =>
      !preferences.notificationsEnabled &&
      !preferences.liveActivitiesEnabled &&
      input.state !== null &&
      input.replay !== true &&
      !input.target.last_aggregate_json,
  });
}

export class FcmDeliveries extends Context.Service<
  FcmDeliveries,
  {
    readonly enqueue: (input: {
      readonly target: LiveActivities.TargetRow;
      readonly state: RelayAgentActivityState | null;
      readonly replay?: boolean;
    }) => Effect.Effect<RelayDeliveryResult | null, FcmDeliveryError>;
    readonly process: (
      job: FcmDeliveryJob,
    ) => Effect.Effect<
      void,
      | FcmDeliveryError
      | FcmClient.FcmClientError
      | PlatformError.PlatformError
      | LiveActivities.LiveActivityTargetListPersistenceError
      | LiveActivities.LiveActivityDeliveryMarkPersistenceError
      | AgentActivityRows.AgentActivityRowListPersistenceError
      | DesktopCompletionPresence.DesktopCompletionPresenceError
      | EnvironmentLinks.EnvironmentLinkLookupPersistenceError
      | EnvironmentLinks.EnvironmentLinkUserListPersistenceError
    >;
  }
>()("t3code-relay/agentActivity/FcmDeliveries") {}

const make = Effect.gen(function* () {
  const config = yield* RelayConfiguration.RelayConfiguration;
  const crypto = yield* Digest.Digest;
  const sender = yield* FcmDeliveryQueueSender.FcmDeliveryQueueSender;
  const client = yield* FcmClient.FcmClient;
  const devices = yield* LiveActivities.LiveActivities;
  const rows = yield* AgentActivityRows.AgentActivityRows;
  const presence = yield* DesktopCompletionPresence.DesktopCompletionPresence;
  const links = yield* EnvironmentLinks.EnvironmentLinks;
  const db = yield* RelayDb.RelayDb;

  return FcmDeliveries.of({
    enqueue: Effect.fn("relay.fcm.enqueue")(function* (input) {
      if (input.target.platform !== "android" || !input.target.push_token) return null;
      if (showsNothing(input)) return null;
      if (!config.fcmServiceAccount) {
        yield* Effect.logWarning("Android notifications are not configured for this relay");
        return {
          deviceId: input.target.device_id,
          kind: "push_notification",
          ok: false,
          apnsStatus: null,
          apnsReason: null,
          apnsId: null,
        };
      }
      const now = yield* DateTime.now;
      const job = {
        userId: input.target.user_id,
        deviceId: input.target.device_id,
        token: input.target.push_token,
        state: input.state,
        ...(input.replay ? { replay: true } : {}),
        queuedAt: now.epochMilliseconds,
      };
      const enqueueError = (cause: unknown) =>
        new FcmDeliveryError({ operation: "enqueue", cause });
      yield* sender.send({ activity: job }).pipe(Effect.mapError(enqueueError));
      const state = input.state;
      const completion = state && !input.replay && completionAlertForUser(state, job.userId);
      if (state && completion && (!completion.seen || completion.holdWhileDesktopActive)) {
        const queuedAt = yield* DateTime.now;
        if (completion.holdWhileDesktopActive) {
          yield* presence
            .recordCompletionEnqueue({
              environmentId: state.environmentId,
              threadId: state.threadId,
              userId: job.userId,
              completedAt: completion.completedAt,
              queuedAt,
            })
            .pipe(Effect.mapError(enqueueError));
        }
        yield* sender
          .send(
            { activity: { ...job, completionOnly: true, queuedAt: queuedAt.epochMilliseconds } },
            completionAlertDelaySeconds(completion.deliverAfter, queuedAt.epochMilliseconds),
          )
          .pipe(Effect.mapError(enqueueError));
      }
      return {
        deviceId: input.target.device_id,
        kind: "push_notification",
        ok: true,
        queued: true,
        apnsStatus: null,
        apnsReason: null,
        apnsId: null,
      };
    }),
    process: Effect.fn("relay.fcm.process")(function* (job) {
      const now = yield* DateTime.now;
      if (now.epochMilliseconds - job.queuedAt > 5 * 60_000) return;
      const targets = yield* devices.listTargets({ userId: job.userId });
      const target = targets.find(
        (device) =>
          device.device_id === job.deviceId &&
          device.platform === "android" &&
          device.push_token === job.token,
      );
      if (!target) return;
      const preferences = decodePreferences(target.preferences_json);
      if (Option.isNone(preferences)) return;

      // Re-read at consumption to honor current links, tokens, preferences, and thread states.
      const states = preferences.value.liveActivitiesEnabled
        ? yield* rows.listForUser({ userId: job.userId })
        : [];
      const aggregate = makeAggregateState({
        activeStates: states,
        userId: job.userId,
        terminalState: null,
        nowMs: now.epochMilliseconds,
      });
      // A cleared card still has a delivery timestamp. Compare all queued threads against
      // an empty card so the first job cannot silently acknowledge another thread's alert.
      const previousAggregate = target.last_aggregate_json
        ? Option.getOrNull(decodePreviousActivity(target.last_aggregate_json))
        : target.last_live_activity_delivery_at && aggregate
          ? { activities: [] }
          : null;
      let alert: ReturnType<typeof androidAlertForState | typeof androidAlertForAggregate> = null;
      const resultIsUnread = (
        row: RelayAgentActivityAggregateState["activities"][number] | RelayAgentActivityState,
      ) =>
        row.notificationEvent?.kind !== "run-ended"
          ? Effect.succeed(true)
          : rows
              .getForUserThread({
                userId: job.userId,
                environmentId: row.environmentId,
                threadId: row.threadId,
                unseenCompletionAt: row.notificationEvent.completedAt,
              })
              .pipe(
                Effect.map((current) => current !== null && current.updatedAt === row.updatedAt),
              );
      // Deletions update the card but must not consume another thread's pending completion alert.
      let acknowledgeAggregate = job.state !== null || job.replay === true || aggregate === null;
      if (job.state && preferences.value.notificationsEnabled) {
        const queuedCompletion = job.completionOnly
          ? completionAlertForUser(job.state, job.userId)
          : undefined;
        if (job.completionOnly && !queuedCompletion) return;
        const state = queuedCompletion?.holdWhileDesktopActive
          ? yield* readCompletionDelivery(rows, presence, {
              ...queuedCompletion,
              environmentId: job.state.environmentId,
              threadId: job.state.threadId,
              desktopHeld: job.desktopHeld,
              queuedAt: job.queuedAt,
            })
          : yield* rows.getForUserThread({
              userId: job.userId,
              environmentId: job.state.environmentId,
              threadId: job.state.threadId,
              ...(queuedCompletion
                ? {
                    requireNotificationsEnabled: true,
                    unseenCompletionAt: queuedCompletion.completedAt,
                  }
                : {}),
            });
        if (
          !job.completionOnly &&
          !previousAggregate &&
          (!state || state.phase !== job.state.phase || state.updatedAt !== job.state.updatedAt)
        )
          return;
        const link = yield* links.getForUser({
          userId: job.userId,
          environmentId: job.state.environmentId,
        });
        const deliveryUsers = link
          ? yield* links.listDeliveryUsersForEnvironment({
              environmentId: job.state.environmentId,
              environmentPublicKey: link.environmentPublicKey,
            })
          : [];
        const deliveryUser = deliveryUsers.find((user) => user.userId === job.userId);
        // Notification-only jobs must not acknowledge another environment's pending card transitions.
        acknowledgeAggregate =
          deliveryUser?.liveActivitiesEnabled === true || !preferences.value.liveActivitiesEnabled;
        if (job.completionOnly) {
          if (!state || !deliveryUser?.notificationsEnabled) return;
          const completion = completionAlertForUser(state, job.userId);
          if (
            !completion ||
            (!queuedCompletion?.holdWhileDesktopActive && completion.seen) ||
            completion.completedAt !== queuedCompletion?.completedAt
          )
            return;
          alert = androidAlertForState(
            state.notificationEvent
              ? state
              : {
                  ...state,
                  notificationEvent: { kind: "run-ended", completedAt: completion.completedAt },
                },
            preferences.value,
            now.epochMilliseconds,
            completion.completedAt,
          );
          acknowledgeAggregate = false;
        } else if (
          deliveryUser?.liveActivitiesEnabled &&
          preferences.value.liveActivitiesEnabled &&
          previousAggregate &&
          aggregate
        ) {
          const environmentIds = [...new Set(aggregate.activities.map((row) => row.environmentId))];
          const allowedEnvironments = new Set<string>();
          for (const environmentId of environmentIds) {
            const environmentLink = yield* links.getForUser({
              userId: job.userId,
              environmentId,
            });
            if (!environmentLink) continue;
            const users = yield* links.listDeliveryUsersForEnvironment({
              environmentId,
              environmentPublicKey: environmentLink.environmentPublicKey,
            });
            if (users.some((user) => user.userId === job.userId && user.notificationsEnabled)) {
              allowedEnvironments.add(environmentId);
            }
          }
          const nextAggregate = {
            ...aggregate,
            activities: aggregate.activities.filter((row) =>
              allowedEnvironments.has(row.environmentId),
            ),
          };
          const suppressedRows = new Set<RelayAgentActivityAggregateState["activities"][number]>();
          for (const row of terminalTransitionRows({
            previousAggregate,
            nextAggregate,
            preferences: preferences.value,
            nowMs: now.epochMilliseconds,
            includeUnobserved: true,
            compareNotificationEvents: true,
          })) {
            if (!(yield* resultIsUnread(row))) suppressedRows.add(row);
          }
          alert = androidAlertForAggregate({
            previousAggregate,
            nextAggregate,
            preferences: preferences.value,
            nowMs: now.epochMilliseconds,
            suppressedRows,
          });
        } else if (
          deliveryUser?.notificationsEnabled &&
          state?.phase === job.state.phase &&
          state.updatedAt === job.state.updatedAt &&
          !state.hiddenFromActivity &&
          !completionAlertForUser(state, job.userId) &&
          !isExpiredAgentActivityState(state, now.epochMilliseconds)
        ) {
          if (yield* resultIsUnread(state)) {
            alert = androidAlertForState(state, preferences.value, now.epochMilliseconds);
          }
        }
      }
      if (job.completionOnly && !alert) return;
      const displayedAggregate = preferences.value.liveActivitiesEnabled ? aggregate : null;
      const active = (displayedAggregate?.activeCount ?? 0) > 0;
      if (!displayedAggregate && !alert && !previousAggregate && job.state !== null) return;
      const data: Record<string, string> = {
        t3_kind: "agent_activity",
        ...androidRecipientData(job.userId, job.deviceId, target.app_version),
        updated_at: String(now.epochMilliseconds),
        ...androidActivityData(displayedAggregate),
        ...alert,
      };
      if (alert) {
        // Hash the full stable group identity to stay within the payload budget.
        const digest = yield* crypto.digest(
          Digest.sha256,
          new TextEncoder().encode(alert.alert_id),
        );
        data.alert_id = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
      }
      const result = yield* client.send({
        token: job.token,
        packageName: target.bundle_id,
        alert: alert !== null,
        data: fitFcmData(data),
      });
      if (result.unregistered) {
        yield* db
          .update(relayMobileDevices)
          .set({ pushToken: null })
          .where(
            and(
              eq(relayMobileDevices.userId, job.userId),
              eq(relayMobileDevices.deviceId, job.deviceId),
              eq(relayMobileDevices.pushToken, job.token),
            ),
          )
          .pipe(
            Effect.mapError(
              (cause) => new FcmDeliveryError({ operation: "invalidate-token", cause }),
            ),
          );
      } else if (acknowledgeAggregate) {
        yield* devices.markDelivery({
          userId: job.userId,
          deviceId: job.deviceId,
          kind: active ? "live_activity_update" : "live_activity_end",
          // Retain terminal rows as the baseline so finished-card replays cannot alert again.
          aggregate: preferences.value.liveActivitiesEnabled ? aggregate : null,
          deliveredAt: DateTime.formatIso(now),
        });
      }
    }),
  });
});

export const layer = Layer.effect(FcmDeliveries, make);
