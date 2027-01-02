import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { QueryBuilder } from "drizzle-orm/pg-core";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as RelayDb from "../db.ts";
import { relayCompletionQueueStarts, relayEnvironmentLinks } from "../persistence/schema.ts";
import { deliveryAttemptRetentionCutoff } from "./DeliveryAttempts.ts";

// Allow 40 seconds for jitter and retries after the desktop's 60-second heartbeat.
const LEASE_SECONDS = 100;

export class DesktopCompletionPresenceError extends Schema.TaggedError<DesktopCompletionPresenceError>()(
  "DesktopCompletionPresenceError",
  { operation: Schema.Literals(["renew", "record-enqueue", "read"]), cause: Schema.Defect() },
) {
  override get message(): string {
    return `Failed to ${this.operation} desktop completion presence`;
  }
}

interface CompletionIdentity {
  readonly environmentId: string;
  readonly threadId: string;
  readonly completedAt: string;
}

export class DesktopCompletionPresence extends Context.Service<
  DesktopCompletionPresence,
  {
    readonly renew: (input: {
      readonly userId: string;
      readonly environmentId: string;
      readonly environmentPublicKey: string;
    }) => Effect.Effect<boolean, DesktopCompletionPresenceError>;
    readonly recordCompletionEnqueue: (
      input: CompletionIdentity & { readonly userId: string; readonly queuedAt: DateTime.Utc },
    ) => Effect.Effect<void, DesktopCompletionPresenceError>;
    readonly overlapsDeliveryWindow: (
      userId: string,
      queuedAt?: number,
      completion?: CompletionIdentity,
    ) => Effect.Effect<boolean, DesktopCompletionPresenceError>;
  }
>()("t3code-relay/agentActivity/DesktopCompletionPresence") {}

const make = Effect.gen(function* () {
  const db = yield* RelayDb.RelayDb;
  const links = relayEnvironmentLinks;
  const starts = relayCompletionQueueStarts;
  return DesktopCompletionPresence.of({
    renew: Effect.fn("relay.desktop_completion_presence.renew")(function* (input) {
      const now = yield* DateTime.now;
      const activeUntil = DateTime.formatIso(DateTime.add(now, { seconds: LEASE_SECONDS }));
      return yield* db
        .update(links)
        .set({
          desktopCompletionActiveUntil: sql`greatest(${links.desktopCompletionActiveUntil}, ${activeUntil})`,
        })
        .where(
          and(
            eq(links.userId, input.userId),
            eq(links.environmentId, input.environmentId),
            eq(links.environmentPublicKey, input.environmentPublicKey),
            isNull(links.revokedAt),
          ),
        )
        .returning({ userId: links.userId })
        .pipe(
          Effect.map((rows) => rows.length > 0),
          Effect.mapError(
            (cause) => new DesktopCompletionPresenceError({ operation: "renew", cause }),
          ),
        );
    }),
    recordCompletionEnqueue: Effect.fn(
      "relay.desktop_completion_presence.record_completion_enqueue",
    )(function* (input) {
      const completedAt = Option.getOrNull(DateTime.make(input.completedAt));
      if (
        completedAt === null ||
        completedAt.epochMilliseconds <
          deliveryAttemptRetentionCutoff(input.queuedAt).epochMilliseconds
      )
        return;
      const queuedAt = DateTime.formatIso(input.queuedAt);
      yield* db
        .insert(starts)
        .select(
          db
            .select({
              environmentId: links.environmentId,
              environmentPublicKey: links.environmentPublicKey,
              threadId: sql<string>`${input.threadId}`.as("thread_id"),
              userId: links.userId,
              completedAt: sql<string>`${DateTime.formatIso(completedAt)}`.as("completed_at"),
              queuedAt: sql<string>`${queuedAt}`.as("queued_at"),
            })
            .from(links)
            .where(
              and(
                eq(links.environmentId, input.environmentId),
                eq(links.userId, input.userId),
                isNull(links.revokedAt),
              ),
            ),
        )
        .onConflictDoUpdate({
          target: [
            starts.environmentId,
            starts.environmentPublicKey,
            starts.threadId,
            starts.userId,
            starts.completedAt,
          ],
          set: { queuedAt },
          setWhere: gt(starts.queuedAt, queuedAt),
        })
        .pipe(
          Effect.mapError(
            (cause) => new DesktopCompletionPresenceError({ operation: "record-enqueue", cause }),
          ),
        );
    }),
    overlapsDeliveryWindow: Effect.fn("relay.desktop_completion_presence.overlaps_delivery_window")(
      function* (userId, queuedAt, completion) {
        const now = yield* DateTime.now;
        const cutoff = DateTime.makeUnsafe(
          Math.min(now.epochMilliseconds, queuedAt ?? now.epochMilliseconds),
        );
        const queueStart = completion
          ? new QueryBuilder()
              .select({ queuedAt: starts.queuedAt })
              .from(starts)
              .innerJoin(
                links,
                and(
                  eq(links.userId, starts.userId),
                  eq(links.environmentId, starts.environmentId),
                  eq(links.environmentPublicKey, starts.environmentPublicKey),
                  isNull(links.revokedAt),
                ),
              )
              .where(
                and(
                  eq(starts.userId, userId),
                  eq(starts.environmentId, completion.environmentId),
                  eq(starts.threadId, completion.threadId),
                  eq(starts.completedAt, completion.completedAt),
                ),
              )
          : null;
        const cutoffIso = DateTime.formatIso(cutoff);
        // By dequeue, all recorded leases have started. Even an expired lease can overlap.
        return yield* db
          .select({ environmentId: links.environmentId })
          .from(links)
          .where(
            and(
              eq(links.userId, userId),
              isNull(links.revokedAt),
              gt(
                links.desktopCompletionActiveUntil,
                queueStart ? sql`least(${cutoffIso}, (${queueStart}))` : cutoffIso,
              ),
            ),
          )
          .limit(1)
          .pipe(
            Effect.map((rows) => rows.length > 0),
            Effect.mapError(
              (cause) => new DesktopCompletionPresenceError({ operation: "read", cause }),
            ),
          );
      },
    ),
  });
});

export const layer = Layer.effect(DesktopCompletionPresence, make);
