import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

class InvalidRelayDatabaseUrl extends Schema.TaggedError<
  InvalidRelayDatabaseUrl,
  { readonly brand: unique symbol }
>()("InvalidRelayDatabaseUrl", {}) {
  override get message(): string {
    return "RELAY_DATABASE_URL must be a PostgreSQL URL with a hostname, database, username, and password.";
  }
}

export const postgresOrigin = Effect.fn("relay.postgresOrigin")((url: Redacted.Redacted<string>) =>
  Effect.try({
    try: () => {
      const parsed = new URL(Redacted.value(url));
      if (
        (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") ||
        !parsed.hostname ||
        !parsed.username ||
        !parsed.password ||
        !parsed.pathname.slice(1) ||
        parsed.hash
      ) {
        throw new InvalidRelayDatabaseUrl();
      }
      return {
        scheme: "postgresql" as const,
        host: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : 5432,
        database: decodeURIComponent(parsed.pathname.slice(1)),
        user: decodeURIComponent(parsed.username),
        password: Redacted.make(decodeURIComponent(parsed.password)),
      };
    },
    catch: () => new InvalidRelayDatabaseUrl(),
  }),
);
