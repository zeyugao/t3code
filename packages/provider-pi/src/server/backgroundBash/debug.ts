// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off - this source executes inside Pi, without Effect.
// Opt-in diagnostics. With `T3_PI_BASH_DEBUG=1` the extension appends JSON Lines
// to `<state root>/debug.log`: errors it would otherwise swallow, and the
// events of a task's life. Nothing here may throw or change behaviour: a failed
// write is dropped. The variable is read on every call.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";

import { stateRoot } from "./launch.ts";
import { oneLine } from "./notify.ts";
import type { Task } from "./registry.ts";

/** The log is rotated at session start once it is larger than this. */
const ROTATE_ABOVE_BYTES = 5 * 1024 * 1024;
/** Gzipped generations kept: `debug.log.1.gz` (newest) to `debug.log.5.gz`. */
const GENERATIONS = 5;

function debugOn(): boolean {
  return process.env.T3_PI_BASH_DEBUG === "1";
}

function debugPath(): string {
  return NodePath.join(stateRoot(), "debug.log");
}

/** Append one JSON line `{t, event, ...fields}`; a `command` field is shown on one line. Never throws. */
export function debug(event: string, fields: Record<string, unknown> = {}): void {
  if (!debugOn()) return;
  try {
    const line: Record<string, unknown> = { t: new Date().toISOString(), event, ...fields };
    if (typeof line.command === "string") line.command = oneLine(line.command);
    NodeFS.mkdirSync(stateRoot(), { recursive: true, mode: 0o700 });
    NodeFS.appendFileSync(debugPath(), `${JSON.stringify(line)}\n`, { mode: 0o600 });
  } catch {
    // a failed debug write is itself dropped
  }
}

/** Log an error the code is about to swallow (or downgrade), tagged with where it happened. */
export function debugError(
  where: string,
  error: unknown,
  fields: Record<string, unknown> = {},
): void {
  const e = error as { message?: unknown; code?: unknown; stack?: unknown } | null | undefined;
  debug("error", {
    where,
    ...fields,
    error: typeof e?.message === "string" ? e.message : String(error),
    code: e?.code,
    stack: e?.stack,
  });
}

/** The fields that identify a task in a log line. */
export function taskFields(task: Task): Record<string, unknown> {
  return {
    task: task.id,
    session: NodePath.basename(NodePath.dirname(task.logPath)),
    pid: task.pid,
    command: task.command,
  };
}

/** The fields that say how a task ended. */
export function exitFields(task: Task): Record<string, unknown> {
  return { ...taskFields(task), state: task.state, exitCode: task.exitCode, reason: task.reason };
}

const generation = (n: number): string => `${debugPath()}.${n}.gz`;

/**
 * At session start: when `debug.log` is over 5 MiB, shift the gzipped
 * generations up (dropping the oldest) and gzip it into `debug.log.1.gz`. The
 * first step renames it to a name only this process uses, so of two processes
 * starting at once only one rotates. Never throws.
 */
export function rotateDebugLog(): void {
  if (!debugOn()) return;
  try {
    const log = debugPath();
    if (!NodeFS.existsSync(log) || NodeFS.statSync(log).size <= ROTATE_ABOVE_BYTES) return;
    const claimed = NodePath.join(
      NodePath.dirname(log),
      `debug.log.${process.pid}.${Date.now()}.rotating`,
    );
    try {
      NodeFS.renameSync(log, claimed);
    } catch {
      return; // another process claimed it first
    }
    if (NodeFS.existsSync(generation(GENERATIONS))) NodeFS.unlinkSync(generation(GENERATIONS));
    for (let n = GENERATIONS - 1; n >= 1; n--) {
      if (NodeFS.existsSync(generation(n))) NodeFS.renameSync(generation(n), generation(n + 1));
    }
    NodeFS.writeFileSync(generation(1), NodeZlib.gzipSync(NodeFS.readFileSync(claimed)), {
      mode: 0o600,
    });
    NodeFS.unlinkSync(claimed);
    debug("rotate", { generations: GENERATIONS });
  } catch (error) {
    debugError("rotate", error);
  }
}
