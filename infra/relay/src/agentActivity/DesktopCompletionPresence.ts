import { and, desc, eq, gt, isNull, sql } from "drizzle-orm";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as RelayDb from "../db.ts";
import { relayEnvironmentLinks } from "../persistence/schema.ts";

const LEASE_SECONDS = 40;
const RECHECK_SECONDS = 25;

export class DesktopCompletionPresenceError extends Schema.TaggedError<DesktopCompletionPresenceError>()(
  "DesktopCompletionPresenceError",
  { operation: Schema.Literals(["renew", "read"]), cause: Schema.Defect() },
) {
  override get message(): string {
    return `Failed to ${this.operation} desktop completion presence`;
  }
}

export class DesktopCompletionPresence extends Context.Service<
  DesktopCompletionPresence,
  {
    readonly renew: (input: {
      readonly userId: string;
      readonly environmentId: string;
      readonly environmentPublicKey: string;
    }) => Effect.Effect<boolean, DesktopCompletionPresenceError>;
    readonly delaySeconds: (
      userId: string,
      queuedAt?: number,
    ) => Effect.Effect<number | null, DesktopCompletionPresenceError>;
  }
>()("t3code-relay/agentActivity/DesktopCompletionPresence") {}

const make = Effect.gen(function* () {
  const db = yield* RelayDb.RelayDb;
  const links = relayEnvironmentLinks;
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
    delaySeconds: Effect.fn("relay.desktop_completion_presence.delay_seconds")(
      function* (userId, queuedAt) {
        const now = yield* DateTime.now;
        const cutoff = DateTime.makeUnsafe(
          Math.min(now.epochMilliseconds, queuedAt ?? now.epochMilliseconds),
        );
        const rows = yield* db
          .select({ activeUntil: links.desktopCompletionActiveUntil })
          .from(links)
          .where(
            and(
              eq(links.userId, userId),
              isNull(links.revokedAt),
              gt(links.desktopCompletionActiveUntil, DateTime.formatIso(cutoff)),
            ),
          )
          .orderBy(desc(links.desktopCompletionActiveUntil))
          .limit(1)
          .pipe(
            Effect.mapError(
              (cause) => new DesktopCompletionPresenceError({ operation: "read", cause }),
            ),
          );
        const activeUntil = rows[0]?.activeUntil;
        const until = activeUntil ? Option.getOrNull(DateTime.make(activeUntil)) : null;
        if (!until) return null;
        return Math.min(
          RECHECK_SECONDS,
          Math.max(0, Math.ceil((until.epochMilliseconds - now.epochMilliseconds) / 1_000)),
        );
      },
    ),
  });
});

export const layer = Layer.effect(DesktopCompletionPresence, make);
