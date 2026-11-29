import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

declare const __T3CODE_PI_BASH_SOURCES__: Readonly<Record<string, string>>;

export const piBashSourceFiles = [
  "LICENSE",
  "bridge.ts",
  "debug.ts",
  "foreground.ts",
  "holds.ts",
  "index.ts",
  "keepalive.ts",
  "kill.ts",
  "launch.ts",
  "logs.ts",
  "logview.ts",
  "notify.ts",
  "output.ts",
  "port.ts",
  "protocol.ts",
  "registry.ts",
  "sanitize.ts",
  "task.ts",
  "watch-events.ts",
  "watch.ts",
] as const;

export const materializePiBash = Effect.fn("materializePiBash")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // This Pi process can reload at any time. Give it a complete, immutable bundle for its lifetime.
  const destination = yield* fs.makeTempDirectoryScoped({ prefix: "t3-pi-bash-" });
  yield* Effect.forEach(
    piBashSourceFiles,
    (file) =>
      Effect.gen(function* () {
        const source =
          typeof __T3CODE_PI_BASH_SOURCES__ !== "undefined"
            ? __T3CODE_PI_BASH_SOURCES__[file]!
            : yield* fs.readFileString(
                yield* path.fromFileUrl(new URL("./backgroundBash/" + file, import.meta.url)),
              );
        yield* fs.writeFileString(path.join(destination, file), source);
      }),
    { discard: true },
  );
  return path.join(destination, "index.ts");
});
