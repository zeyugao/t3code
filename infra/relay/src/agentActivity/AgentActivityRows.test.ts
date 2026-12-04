import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import { makePgliteRelayDb } from "../persistence/pgliteTestDb.ts";
import { relayAgentActivityRows } from "../persistence/schema.ts";
import * as AgentActivityRows from "./AgentActivityRows.ts";

describe("AgentActivityRows", () => {
  it.effect("prunes finished rows after 30 minutes and any row the read side has expired", () =>
    Effect.gen(function* () {
      const now = Date.parse("2026-06-01T00:00:00.000Z");
      yield* TestClock.setTime(now);
      const minutesAgo = (minutes: number) =>
        DateTime.formatIso(DateTime.makeUnsafe(now - minutes * 60_000));
      const { db, layer } = yield* makePgliteRelayDb;
      const row = (
        threadId: string,
        phase: RelayAgentActivityState["phase"],
        updatedAt: string,
      ) => ({
        environmentId: "env-1",
        environmentPublicKey: "key-1",
        threadId,
        stateJson: { phase, updatedAt } as RelayAgentActivityState,
        updatedAt,
        createdAt: updatedAt,
      });
      yield* Effect.promise(() =>
        db
          .insert(relayAgentActivityRows)
          .values([
            row("old-completed", "completed", minutesAgo(31)),
            row("recent-completed", "completed", minutesAgo(29)),
            row("abandoned-running", "running", minutesAgo(24 * 60 + 1)),
            row("waiting", "waiting_for_input", minutesAgo(24 * 60 - 1)),
          ]),
      );
      const rows = yield* Effect.service(AgentActivityRows.AgentActivityRows).pipe(
        Effect.provide(AgentActivityRows.layer.pipe(Layer.provide(layer))),
      );

      yield* rows.prune;
      const remaining = yield* Effect.promise(() => db.select().from(relayAgentActivityRows));
      expect(remaining.map((remainingRow) => remainingRow.threadId).toSorted()).toEqual([
        "recent-completed",
        "waiting",
      ]);
    }),
  );
});

import * as NodeServices from "@effect/platform-node/NodeServices";
import { PgClient } from "@effect/sql-pg/PgClient";
import { PGlite } from "@electric-sql/pglite";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { proxyChain } from "alchemy/Util/proxy-chain";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import { drizzle } from "drizzle-orm/pglite";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as RelayDb from "../db.ts";
import { relayEnvironmentLinks } from "../persistence/schema.ts";
import * as DesktopCompletionPresence from "./DesktopCompletionPresence.ts";
import { readCompletionDelivery } from "./completionAlerts.ts";
const layerDb = Layer.effect(
  RelayDb.RelayDb,
  Effect.gen(function* () {
    const pg = yield* Effect.acquireRelease(
      Effect.promise(() => PGlite.create()),
      (client) => Effect.promise(() => client.close()),
    );
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* path.fromFileUrl(
      new URL("../../migrations/postgres/", import.meta.url),
    );
    for (const name of (yield* fs.readDirectory(directory)).toSorted()) {
      const migration = yield* fs.readFileString(path.join(directory, name, "migration.sql"));
      yield* Effect.promise(() => pg.exec(migration));
    }
    yield* Effect.promise(() =>
      drizzle({ client: pg })
        .insert(relayEnvironmentLinks)
        .values(
          (
            [
              ["owner", "env"],
              ["another-recipient", "env"],
              ["owner", "second-env"],
            ] as const
          ).map(([userId, environmentId]) => ({
            userId,
            environmentId,
            environmentPublicKey: "key",
            endpointHttpBaseUrl: "https://env.test",
            endpointWsBaseUrl: "wss://env.test",
            endpointProviderKind: "cloudflare_tunnel",
            createdAt: completion,
            updatedAt: completion,
          })),
        ),
    );
    // Run the production Drizzle queries against isolated Postgres in-process.
    const client = {
      unsafe: (sql: string, params: unknown[]) => ({
        raw: Effect.promise(() => pg.query(sql, params)),
        withoutTransform: Effect.promise(async () => (await pg.query(sql, params)).rows),
        values: Effect.promise(
          async () => (await pg.query(sql, params, { rowMode: "array" })).rows,
        ),
      }),
    } as unknown as PgClient;
    const db = yield* PgDrizzle.makeWithDefaults().pipe(Effect.provideService(PgClient, client));
    return proxyChain(Effect.succeed(db));
  }),
).pipe(Layer.provide(NodeServices.layer));

const completion = "2026-11-01T00:00:00.000Z";
const identity = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const state: RelayAgentActivityState = {
  ...identity,
  projectTitle: "Project",
  threadTitle: "Thread",
  modelTitle: "Model",
  phase: "completed",
  headline: "Completed",
  updatedAt: completion,
  deepLink: "/",
  mobileCompletionAlert: {
    userId: "owner",
    completedAt: completion,
    deliverAfter: "2026-11-01T00:00:30.000Z",
    seen: false,
  },
};

describe("completion delivery state", () => {
  it.effect(
    "detects overlapping desktop leases across linked environments, even after expiry",
    () =>
      Effect.gen(function* () {
        const presence = yield* DesktopCompletionPresence.DesktopCompletionPresence;
        const owner = { userId: "owner", environmentId: "env", environmentPublicKey: "key" };
        expect(yield* presence.renew({ ...owner, environmentPublicKey: "other-key" })).toBe(false);
        expect(yield* presence.overlapsDeliveryWindow("owner")).toBe(false);
        expect(yield* presence.renew(owner)).toBe(true);
        expect(yield* presence.overlapsDeliveryWindow("owner")).toBe(true);
        expect(yield* presence.overlapsDeliveryWindow("another-recipient")).toBe(false);
        yield* TestClock.adjust("65 seconds");
        expect(yield* presence.overlapsDeliveryWindow("owner", 59_999)).toBe(true);
        expect(yield* presence.overlapsDeliveryWindow("owner", 60_000)).toBe(false);
        expect(yield* presence.renew({ ...owner, environmentId: "second-env" })).toBe(true);
        yield* TestClock.adjust("65 seconds");
        expect(yield* presence.overlapsDeliveryWindow("owner", 62_000)).toBe(true);
        expect(yield* presence.overlapsDeliveryWindow("owner", 125_000)).toBe(false);
        expect(yield* presence.overlapsDeliveryWindow("another-recipient", 62_000)).toBe(false);
      }).pipe(Effect.provide(DesktopCompletionPresence.layer.pipe(Layer.provide(layerDb)))),
  );
  it.effect("keeps the first enqueue time when a completion is published again", () =>
    Effect.gen(function* () {
      const rows = yield* AgentActivityRows.AgentActivityRows;
      const presence = yield* DesktopCompletionPresence.DesktopCompletionPresence;
      yield* TestClock.setTime(Date.parse(completion));
      const alert = {
        userId: "owner",
        completedAt: completion,
        deliverAfter: completion,
        seen: false,
        holdWhileDesktopActive: true as const,
      };
      const identityForAlert = { ...identity, userId: alert.userId, completedAt: completion };
      yield* presence.renew({
        userId: alert.userId,
        environmentId: "second-env",
        environmentPublicKey: "key",
      });
      yield* rows.upsert({
        environmentPublicKey: "key",
        state: { ...state, mobileCompletionAlert: alert },
      });
      yield* presence.recordCompletionEnqueue({
        ...identityForAlert,
        queuedAt: yield* DateTime.now,
      });
      yield* TestClock.adjust("31 minutes");
      const now = yield* DateTime.now;
      yield* rows.prune;
      const updatedAt = DateTime.formatIso(now);
      const republished = { ...state, updatedAt, mobileCompletionAlert: alert };
      yield* rows.upsert({ environmentPublicKey: "key", state: republished });
      yield* presence.recordCompletionEnqueue({ ...identityForAlert, queuedAt: now });
      // Either copy can leave the queue first.
      expect(
        yield* readCompletionDelivery(rows, presence, {
          ...identityForAlert,
          queuedAt: now.epochMilliseconds,
        }),
      ).toBeNull();
      const next = {
        ...state,
        updatedAt,
        mobileCompletionAlert: { ...alert, completedAt: updatedAt },
      };
      yield* rows.upsert({ environmentPublicKey: "key", state: next });
      expect(
        yield* readCompletionDelivery(rows, presence, {
          ...identityForAlert,
          completedAt: updatedAt,
          queuedAt: now.epochMilliseconds,
        }),
      ).toEqual(next);
      yield* TestClock.adjust("24 hours");
      const later = yield* DateTime.now;
      yield* rows.prune;
      yield* rows.upsert({
        environmentPublicKey: "key",
        state: { ...republished, updatedAt: DateTime.formatIso(later) },
      });
      yield* presence.recordCompletionEnqueue({ ...identityForAlert, queuedAt: later });
      expect(
        yield* presence.overlapsDeliveryWindow(
          alert.userId,
          later.epochMilliseconds,
          identityForAlert,
        ),
      ).toBe(false);
      expect(
        yield* readCompletionDelivery(rows, presence, {
          ...identityForAlert,
          queuedAt: later.epochMilliseconds,
        }),
      ).toBeNull();
    }).pipe(
      Effect.provide(
        Layer.merge(AgentActivityRows.layer, DesktopCompletionPresence.layer).pipe(
          Layer.provide(layerDb),
        ),
      ),
    ),
  );
  it.effect(
    "survives a late unread publish, without suppressing other recipients or completions",
    () =>
      Effect.gen(function* () {
        const rows = yield* AgentActivityRows.AgentActivityRows;
        const receipt = {
          ...identity,
          environmentPublicKey: "key",
          userId: "owner",
          completedAt: DateTime.makeUnsafe(completion),
        };
        const read = (userId: string, unseenCompletionAt = completion) =>
          rows.getForUserThread({
            ...identity,
            userId,
            requireNotificationsEnabled: true,
            unseenCompletionAt,
          });
        yield* rows.upsert({ environmentPublicKey: "key", state });
        expect(yield* read("owner")).toEqual(state);
        yield* rows.recordCompletionReceipt(receipt);
        yield* rows.recordCompletionReceipt(receipt);
        yield* rows.remove({ ...identity, environmentPublicKey: "key" });
        yield* rows.upsert({ environmentPublicKey: "key", state });
        expect(yield* read("owner")).toBeNull();
        expect(yield* read("another-recipient")).toEqual(state);
        expect(yield* read("owner", "2026-11-01T00:01:00.000Z")).toEqual(state);
        const failure = {
          ...state,
          phase: "failed" as const,
          notificationEvent: { kind: "run-ended" as const, completedAt: completion },
        };
        yield* rows.upsert({ environmentPublicKey: "key", state: failure });
        expect(
          yield* rows.getForUserThread({ ...identity, userId: "owner", requireUnreadResult: true }),
        ).toBeNull();
        expect(
          yield* rows.getForUserThread({
            ...identity,
            userId: "another-recipient",
            requireUnreadResult: true,
          }),
        ).toEqual(failure);
      }).pipe(Effect.provide(AgentActivityRows.layer.pipe(Layer.provide(layerDb)))),
  );
});
