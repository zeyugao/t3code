import * as NodeServices from "@effect/platform-node/NodeServices";
import { PgClient } from "@effect/sql-pg/PgClient";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { RelayAgentActivityState } from "@t3tools/contracts/relay";
import { proxyChain } from "alchemy/Util/proxy-chain";
import * as PgDrizzle from "drizzle-orm/effect-postgres";
import { drizzle } from "drizzle-orm/pglite";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as RelayDb from "../db.ts";
import { relayEnvironmentLinks } from "../persistence/schema.ts";
import * as AgentActivityRows from "./AgentActivityRows.ts";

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
          ["owner", "another-recipient"].map((userId) => ({
            userId,
            environmentId: "env",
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

describe("completion receipts", () => {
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
      }).pipe(Effect.provide(AgentActivityRows.layer.pipe(Layer.provide(layerDb)))),
  );
});
