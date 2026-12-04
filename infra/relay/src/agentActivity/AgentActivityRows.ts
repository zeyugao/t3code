import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import { RelayAgentActivityState as RelayAgentActivityStateSchema } from "@t3tools/contracts/relay";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { and, desc, eq, isNull, lt, notExists, or, sql } from "drizzle-orm";

import { QueryBuilder } from "drizzle-orm/pg-core";

import * as RelayDb from "../db.ts";
import {
  relayAgentActivityRows,
  relayCompletionQueueStarts,
  relayCompletionReceipts,
  relayEnvironmentLinks,
} from "../persistence/schema.ts";
import { deliveryAttemptRetentionCutoff } from "./DeliveryAttempts.ts";
import { MAX_AGENT_ACTIVITY_ROW_TTL_MS } from "./agentActivityPayloads.ts";

export class AgentActivityRowUpsertPersistenceError extends Schema.TaggedError<AgentActivityRowUpsertPersistenceError>()(
  "AgentActivityRowUpsertPersistenceError",
  {
    environmentId: Schema.String,
    threadId: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to persist agent activity state for environment ${this.environmentId}, thread ${this.threadId}.`;
  }
}

export class AgentActivityRowDeletePersistenceError extends Schema.TaggedError<AgentActivityRowDeletePersistenceError>()(
  "AgentActivityRowDeletePersistenceError",
  {
    environmentId: Schema.String,
    threadId: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to delete agent activity state for environment ${this.environmentId}, thread ${this.threadId}.`;
  }
}

export class AgentActivityRowPrunePersistenceError extends Schema.TaggedError<AgentActivityRowPrunePersistenceError>()(
  "AgentActivityRowPrunePersistenceError",
  {
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return "Failed to prune finished and expired agent activity rows.";
  }
}

const TERMINAL_AGENT_ACTIVITY_ROW_RETENTION_MINUTES = 30;

export class AgentActivityRowListPersistenceError extends Schema.TaggedError<AgentActivityRowListPersistenceError>()(
  "AgentActivityRowListPersistenceError",
  {
    userId: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to list agent activity state for user ${this.userId}.`;
  }
}

export class AgentActivityRows extends Context.Service<
  AgentActivityRows,
  {
    readonly upsert: (input: {
      readonly environmentPublicKey: string;
      readonly state: RelayAgentActivityState;
    }) => Effect.Effect<void, AgentActivityRowUpsertPersistenceError>;
    /** Deletes finished rows after a short grace and any row the read side already treats as expired. */
    readonly prune: Effect.Effect<void, AgentActivityRowPrunePersistenceError>;
    readonly recordCompletionReceipt: (input: {
      readonly environmentId: string;
      readonly environmentPublicKey: string;
      readonly threadId: string;
      readonly userId: string;
      readonly completedAt: DateTime.Utc;
    }) => Effect.Effect<void, AgentActivityRowUpsertPersistenceError>;
    readonly remove: (input: {
      readonly environmentId: string;
      readonly environmentPublicKey: string;
      readonly threadId: string;
    }) => Effect.Effect<void, AgentActivityRowDeletePersistenceError>;
    readonly listForUser: (input: {
      readonly userId: string;
    }) => Effect.Effect<
      ReadonlyArray<RelayAgentActivityState>,
      AgentActivityRowListPersistenceError
    >;
    readonly getForUserThread: (input: {
      readonly userId: string;
      readonly environmentId: string;
      readonly threadId: string;
      readonly requireNotificationsEnabled?: boolean;
      readonly unseenCompletionAt?: string;
      readonly requireUnreadResult?: boolean;
    }) => Effect.Effect<RelayAgentActivityState | null, AgentActivityRowListPersistenceError>;
  }
>()("t3code-relay/agentActivity/AgentActivityRows") {}

const decodeJsonString = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

const encodeRelayAgentActivityStateJson = Schema.encodeEffect(
  Schema.fromJsonString(RelayAgentActivityStateSchema),
);

const decodeRelayAgentActivityState = Schema.decodeUnknownOption(RelayAgentActivityStateSchema);

const make = Effect.gen(function* () {
  const db = yield* RelayDb.RelayDb;

  return AgentActivityRows.of({
    upsert: Effect.fn("relay.agent_activity_rows.upsert")(function* (input) {
      yield* Effect.annotateCurrentSpan({
        "relay.environment_id": input.state.environmentId,
        "relay.thread_id": input.state.threadId,
      });
      const now = yield* DateTime.now;
      const stateJson = yield* encodeRelayAgentActivityStateJson(input.state).pipe(
        Effect.flatMap(decodeJsonString),
        Effect.map(Function.cast<unknown, RelayAgentActivityState>),
        Effect.mapError(
          (cause) =>
            new AgentActivityRowUpsertPersistenceError({
              environmentId: input.state.environmentId,
              threadId: input.state.threadId,
              cause,
            }),
        ),
      );
      yield* db
        .insert(relayAgentActivityRows)
        .values({
          environmentId: input.state.environmentId,
          environmentPublicKey: input.environmentPublicKey,
          threadId: input.state.threadId,
          stateJson,
          updatedAt: input.state.updatedAt,
          createdAt: DateTime.formatIso(now),
        })
        .onConflictDoUpdate({
          target: [
            relayAgentActivityRows.environmentId,
            relayAgentActivityRows.environmentPublicKey,
            relayAgentActivityRows.threadId,
          ],
          set: {
            stateJson,
            updatedAt: input.state.updatedAt,
          },
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new AgentActivityRowUpsertPersistenceError({
                environmentId: input.state.environmentId,
                threadId: input.state.threadId,
                cause,
              }),
          ),
        );
    }),

    recordCompletionReceipt: Effect.fn("relay.agent_activity_rows.record_completion_receipt")(
      function* ({ completedAt, ...identity }) {
        const now = yield* DateTime.now;
        yield* db
          .insert(relayCompletionReceipts)
          .select(
            db
              .select({
                environmentId: relayEnvironmentLinks.environmentId,
                environmentPublicKey: relayEnvironmentLinks.environmentPublicKey,
                threadId: sql<string>`${identity.threadId}`.as("thread_id"),
                userId: relayEnvironmentLinks.userId,
                completedAt: sql<string>`${DateTime.formatIso(completedAt)}`.as("completed_at"),
                receivedAt: sql<string>`${DateTime.formatIso(now)}`.as("received_at"),
              })
              .from(relayEnvironmentLinks)
              .where(
                and(
                  eq(relayEnvironmentLinks.environmentId, identity.environmentId),
                  eq(relayEnvironmentLinks.environmentPublicKey, identity.environmentPublicKey),
                  eq(relayEnvironmentLinks.userId, identity.userId),
                  isNull(relayEnvironmentLinks.revokedAt),
                ),
              ),
          )
          .onConflictDoNothing()
          .pipe(
            Effect.mapError(
              (cause) =>
                new AgentActivityRowUpsertPersistenceError({
                  environmentId: identity.environmentId,
                  threadId: identity.threadId,
                  cause,
                }),
            ),
          );
      },
    ),

    remove: Effect.fn("relay.agent_activity_rows.remove")(function* (input) {
      yield* Effect.annotateCurrentSpan({
        "relay.environment_id": input.environmentId,
        "relay.thread_id": input.threadId,
      });
      yield* db
        .delete(relayAgentActivityRows)
        .where(
          and(
            eq(relayAgentActivityRows.environmentId, input.environmentId),
            eq(relayAgentActivityRows.environmentPublicKey, input.environmentPublicKey),
            eq(relayAgentActivityRows.threadId, input.threadId),
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) =>
              new AgentActivityRowDeletePersistenceError({
                environmentId: input.environmentId,
                threadId: input.threadId,
                cause,
              }),
          ),
        );
    }),

    prune: Effect.gen(function* () {
      const now = yield* DateTime.now;
      const terminalBefore = DateTime.formatIso(
        DateTime.subtract(now, { minutes: TERMINAL_AGENT_ACTIVITY_ROW_RETENTION_MINUTES }),
      );
      const expiredBefore = DateTime.formatIso(
        DateTime.subtract(now, { milliseconds: MAX_AGENT_ACTIVITY_ROW_TTL_MS }),
      );
      yield* Effect.annotateCurrentSpan({
        "relay.agent_activity_prune.terminal_before": terminalBefore,
        "relay.agent_activity_prune.expired_before": expiredBefore,
      });
      const completionBefore = DateTime.formatIso(
        deliveryAttemptRetentionCutoff(yield* DateTime.now),
      );
      yield* db
        .delete(relayAgentActivityRows)
        .where(
          or(
            and(
              sql`${relayAgentActivityRows.stateJson} ->> 'phase' IN ('completed', 'failed')`,
              lt(relayAgentActivityRows.updatedAt, terminalBefore),
            ),
            lt(relayAgentActivityRows.updatedAt, expiredBefore),
          ),
        );
      yield* db
        .delete(relayCompletionReceipts)
        .where(lt(relayCompletionReceipts.receivedAt, terminalBefore));
      yield* db
        .delete(relayCompletionQueueStarts)
        .where(
          and(
            lt(relayCompletionQueueStarts.queuedAt, completionBefore),
            lt(relayCompletionQueueStarts.completedAt, completionBefore),
          ),
        );
    }).pipe(
      Effect.mapError((cause) => new AgentActivityRowPrunePersistenceError({ cause })),
      Effect.withSpan("relay.agent_activity_rows.prune"),
    ),

    listForUser: Effect.fn("relay.agent_activity_rows.list_for_user")(function* (input) {
      return yield* db
        .select({ stateJson: relayAgentActivityRows.stateJson })
        .from(relayAgentActivityRows)
        .innerJoin(
          relayEnvironmentLinks,
          and(
            eq(relayEnvironmentLinks.environmentId, relayAgentActivityRows.environmentId),
            eq(
              relayEnvironmentLinks.environmentPublicKey,
              relayAgentActivityRows.environmentPublicKey,
            ),
          ),
        )
        .where(
          and(
            eq(relayEnvironmentLinks.userId, input.userId),
            isNull(relayEnvironmentLinks.revokedAt),
            eq(relayEnvironmentLinks.liveActivitiesEnabled, true),
          ),
        )
        .orderBy(desc(relayAgentActivityRows.updatedAt))
        .pipe(
          Effect.map((rows) =>
            rows.flatMap((row) => Option.toArray(decodeRelayAgentActivityState(row.stateJson))),
          ),
          Effect.mapError(
            (cause) =>
              new AgentActivityRowListPersistenceError({
                userId: input.userId,
                cause,
              }),
          ),
        );
    }),

    getForUserThread: Effect.fn("relay.agent_activity_rows.get_for_user_thread")(function* (input) {
      const completedAt =
        input.unseenCompletionAt ??
        (input.requireUnreadResult
          ? sql<string>`${relayAgentActivityRows.stateJson} -> 'notificationEvent' ->> 'completedAt'`
          : undefined);
      return yield* db
        .select({ stateJson: relayAgentActivityRows.stateJson })
        .from(relayAgentActivityRows)
        .innerJoin(
          relayEnvironmentLinks,
          and(
            eq(relayEnvironmentLinks.environmentId, relayAgentActivityRows.environmentId),
            eq(
              relayEnvironmentLinks.environmentPublicKey,
              relayAgentActivityRows.environmentPublicKey,
            ),
          ),
        )
        .where(
          and(
            eq(relayEnvironmentLinks.userId, input.userId),
            isNull(relayEnvironmentLinks.revokedAt),
            input.requireNotificationsEnabled
              ? eq(relayEnvironmentLinks.notificationsEnabled, true)
              : undefined,
            eq(relayAgentActivityRows.environmentId, input.environmentId),
            eq(relayAgentActivityRows.threadId, input.threadId),
            completedAt === undefined
              ? undefined
              : notExists(
                  new QueryBuilder()
                    .select({ userId: relayCompletionReceipts.userId })
                    .from(relayCompletionReceipts)
                    .where(
                      and(
                        eq(
                          relayCompletionReceipts.environmentId,
                          relayAgentActivityRows.environmentId,
                        ),
                        eq(
                          relayCompletionReceipts.environmentPublicKey,
                          relayAgentActivityRows.environmentPublicKey,
                        ),
                        eq(relayCompletionReceipts.threadId, relayAgentActivityRows.threadId),
                        eq(relayCompletionReceipts.userId, input.userId),
                        eq(relayCompletionReceipts.completedAt, completedAt),
                      ),
                    ),
                ),
          ),
        )
        .orderBy(desc(relayAgentActivityRows.updatedAt))
        .pipe(
          Effect.map((rows) => {
            for (const row of rows) {
              const decoded = decodeRelayAgentActivityState(row.stateJson);
              if (Option.isSome(decoded)) {
                return decoded.value;
              }
            }
            return null;
          }),
          Effect.mapError(
            (cause) =>
              new AgentActivityRowListPersistenceError({
                userId: input.userId,
                cause,
              }),
          ),
        );
    }),
  });
});

export const layer = Layer.effect(AgentActivityRows, make);
