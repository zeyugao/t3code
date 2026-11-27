import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

import { postgresOrigin } from "./externalPostgres.ts";

it.effect("connects Hyperdrive to an external Postgres database with escaped credentials", () =>
  Effect.gen(function* () {
    const origin = yield* postgresOrigin(
      Redacted.make(
        "postgresql://relay.user:p%40ss%2Fword@db.example.net/postgres?sslmode=require",
      ),
    );
    expect(origin).toMatchObject({
      scheme: "postgresql",
      host: "db.example.net",
      port: 5432,
      database: "postgres",
      user: "relay.user",
    });
    expect(Redacted.value(origin.password)).toBe("p@ss/word");
  }),
);

it.effect("rejects a malformed database URL without including the credentials in the error", () =>
  Effect.gen(function* () {
    const result = yield* postgresOrigin(
      Redacted.make("https://relay:private-value@db.example.net/postgres"),
    ).pipe(Effect.flip);
    expect(result._tag).toBe("InvalidRelayDatabaseUrl");
    expect(result.message).not.toContain("private-value");
  }),
);
