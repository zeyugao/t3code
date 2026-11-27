import type { PgClient } from "@effect/sql-pg/PgClient";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Drizzle from "@alchemy.run/drizzle";
import * as Planetscale from "@alchemy.run/planetscale";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import type { EffectPgDatabase } from "drizzle-orm/effect-postgres";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

import { relayDatabaseMode } from "./dbConfig.ts";
import { postgresOrigin } from "./externalPostgres.ts";

export class RelayDb extends Context.Service<
  RelayDb,
  EffectPgDatabase & {
    readonly $client: PgClient;
  }
>()("t3code-relay/db/RelayDb") {}

export class RelayTransactions extends Context.Service<
  RelayTransactions,
  {
    readonly withTransaction: RelayDb["Service"]["$client"]["withTransaction"];
  }
>()("t3code-relay/db/RelayTransactions") {
  static readonly layer = Layer.effect(
    RelayTransactions,
    Effect.gen(function* () {
      const db = yield* RelayDb;
      return RelayTransactions.of({
        withTransaction: db.$client.withTransaction,
      });
    }),
  );
}

export const PlanetscaleDatabase = Effect.gen(function* () {
  const { stage } = yield* Alchemy.Stack;
  const schema = yield* Drizzle.Schema("RelaySchema", {
    schema: "./src/persistence/schema.ts",
    out: "./migrations/postgres",
    dialect: "postgres",
  });

  const mode = relayDatabaseMode(stage);
  const database =
    mode === "shared-database"
      ? yield* Planetscale.PostgresDatabase("RelayPostgresDatabase", {
          name: "t3coderelay",
          region: { slug: "us-west" },
          clusterSize: "PS_320",
          migrations: { dir: schema.out, table: "relay_migrations" },
          replicas: 2,
        }).pipe(RemovalPolicy.retain())
      : yield* Planetscale.PostgresDatabase.ref("RelayPostgresDatabase", {
          stage: "prod",
        });
  const branch =
    mode === "stage-branch"
      ? yield* Planetscale.PostgresBranch("RelayPostgresBranch", {
          database,
          migrations: { dir: schema.out, table: "relay_migrations" },
        })
      : undefined;

  const runtimeRole = yield* Planetscale.PostgresRole("RelayPostgresRuntimeRole", {
    database,
    ...(branch ? { branch } : {}),
    inheritedRoles: ["pg_read_all_data", "pg_write_all_data"],
  });

  return { branch, database, runtimeRole };
});

// Created in the PlanetScale dashboard on prod's main branch; Alchemy has no resource for it.
// A dedicated bouncer runs off the primary node, so pooling no longer competes with Postgres for CPU.
const RELAY_DEDICATED_PGBOUNCER = "relay";

export const RelayHyperdrive = Effect.gen(function* () {
  const { stage } = yield* Alchemy.Stack;
  const external = yield* Config.option(Config.Redacted("RELAY_DATABASE_URL"));
  const origin = Option.isSome(external)
    ? yield* postgresOrigin(external.value).pipe(
        Effect.mapError(
          (error) =>
            new Config.ConfigError(
              new Schema.SchemaError(new SchemaIssue.InvalidValue({ message: error.message })),
            ),
        ),
      )
    : yield* Effect.gen(function* () {
        const { runtimeRole } = yield* PlanetscaleDatabase;
        // PlanetScale routes `user|bouncer` to the dedicated pooler.
        return relayDatabaseMode(stage) === "shared-database"
          ? Output.map(runtimeRole.pooledOrigin, (origin) => ({
              ...origin,
              user: `${origin.user}|${RELAY_DEDICATED_PGBOUNCER}`,
            }))
          : runtimeRole.pooledOrigin;
      });
  const ca = yield* Config.option(Config.NonEmptyString("RELAY_DATABASE_CA_PEM"));
  const originCa =
    Option.isSome(external) && Option.isSome(ca)
      ? yield* Cloudflare.MtlsCertificate.MtlsCertificate("RelayDatabaseCa", {
          ca: true,
          certificates: ca.value,
        })
      : undefined;
  return yield* Cloudflare.Hyperdrive.Connection("RelayHyperdrive", {
    origin,
    ...(Option.isSome(external) && {
      mtls: {
        sslmode: "verify-full",
        ...(originCa && { caCertificateId: originCa.mtlsCertificateId }),
      },
    }),
    caching: {
      disabled: true,
    },
    originConnectionLimit: Option.isSome(external) ? 20 : 200,
  });
});
