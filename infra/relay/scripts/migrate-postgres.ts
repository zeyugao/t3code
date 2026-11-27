import * as PgClient from "@effect/sql-pg/PgClient";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as Drizzle from "drizzle-orm/effect-postgres";
import { migrate } from "drizzle-orm/effect-postgres/migrator";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";

const main = Effect.gen(function* () {
  const url = new URL(Redacted.value(yield* Config.Redacted("RELAY_MIGRATION_DATABASE_URL")));
  url.search = "";
  const ca = yield* Config.option(Config.NonEmptyString("RELAY_DATABASE_CA_PEM"));
  yield* Effect.gen(function* () {
    const db = yield* Drizzle.makeWithDefaults();
    yield* migrate(db, {
      migrationsFolder: new URL("../migrations/postgres/", import.meta.url).pathname,
      migrationsSchema: "overkite_relay_migrations",
    });
  }).pipe(
    Effect.provide(
      PgClient.layer({
        url: Redacted.make(url.toString()),
        ssl: { rejectUnauthorized: true, ...(Option.isSome(ca) && { ca: ca.value }) },
      }),
    ),
  );
  yield* Effect.logInfo("Relay Postgres migrations applied");
});

NodeRuntime.runMain(main.pipe(Effect.scoped));
