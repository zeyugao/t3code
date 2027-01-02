// oxlint-disable effecttsgo/node-builtin-import,effecttsgo/global-date,effecttsgo/global-timers -- this source executes inside Pi, without Effect.
// A foreground `bash` call. Pi's own `bash` runs unchanged, over a custom
// `exec` (its `BashOperations`) that starts the command through the same
// detached wrapper background tasks use and feeds the log back through `onData`.
// On promotion the same live process becomes a registered task, and `exec` ends as if
// the command had finished, so the delegate closes
// its own output and returns what it has. The call then answers with that output
// and the task id. Nothing in the delegate is left pending or leaked, the turn's
// abort signal stops reaching the process, and no more output flows to the call.
import * as NodeFS from "node:fs";
import * as NodeStringDecoder from "node:string_decoder";

import {
  type BashOperations,
  createBashToolDefinition,
  type ExtensionContext,
  type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";

import { debug, debugError, taskFields } from "./debug.ts";
import { killGroupNow } from "./kill.ts";
import { resolveShell, SESSION_ENV_KEYS } from "./launch.ts";
import { logLimitBytes, overLogLimit } from "./logs.ts";
import { markerNeedle, openView, type View } from "./logview.ts";
import { processPort } from "./port.ts";
import {
  adopt,
  forgetGroup,
  getRegistry,
  launchGroup,
  makeTask,
  release,
  reserve,
  type Task,
} from "./registry.ts";
import { sanitize } from "./sanitize.ts";

/**
 * Told whenever a command goes on as a task. An unmarked task does not keep the thread Working,
 * so a delegated child that ends its turn on one hands its parent an unfinished result.
 */
function backgroundText(id: string, held: boolean): string {
  return (
    "Its exit is reported automatically and wakes you if your turn has ended, so do not sleep or poll. " +
    (held
      ? "It is marked as waited on: once nothing else is left to do, end your turn."
      : `It is not marked as waited on. If your work needs its result, call \`t3_background_wait\` with \`taskIds: ["${id}"]\` before you end your turn. Leave dev servers and other services unmarked.`)
  );
}

const LOG_POLL_MS = 50;
const LATE_GRACE_MS = 100;
const OUTPUT_CHUNK_BYTES = 256 * 1024;
const MAX_TIMEOUT_MS = 2_147_483_647;

type PromotionReason = "action" | "steer" | "waitFor";

const waitForExit = (reason: PromotionReason, waitFor: string | undefined) =>
  reason === "steer" && waitFor === undefined;

/** A foreground call in flight that the bridge can promote. */
export type ForegroundRun = {
  toolCallId: string;
  command: string;
  /** When the command started, in `Date.now()` terms. */
  startedAt: number;
  promote(reason?: "steer" | "action"): boolean;
};

/** Pi's `resolveTimeoutMs`: the same bounds and the same error text. */
function checkTimeout(timeout: number | undefined): void {
  if (timeout === undefined) return;
  if (!Number.isFinite(timeout) || timeout <= 0)
    throw new Error("Invalid timeout: must be a finite number of seconds");
  if (timeout * 1000 > MAX_TIMEOUT_MS)
    throw new Error(`Invalid timeout: maximum is ${MAX_TIMEOUT_MS / 1000} seconds`);
}

/**
 * The bytes of `data` that cannot yet be told from the start of the exit marker: a
 * trailing partial `\n__PI_BG_EXIT__:<nonce>:<digits>`. A lone newline waits for the next
 * read while the command runs, but is output once no more is coming (`last`).
 */
function heldBack(data: Buffer, nonce: string, last: boolean): number {
  const needle = markerNeedle(nonce).toString("latin1");
  const from = data.lastIndexOf(0x0a);
  if (from < 0 || (last && from === data.length - 1)) return 0;
  const tail = data.toString("latin1", from);
  return needle.startsWith(tail) || tail.startsWith(needle) ? data.length - from : 0;
}

type Promotion = { task: Task; elapsedMs: number; reason: PromotionReason };

type Run = {
  promotion: Promotion | undefined;
  waitFor?: string | undefined;
  keepAlive?: boolean | undefined;
  matched: boolean;
};

function operations(ctx: ExtensionContext, run: Run, toolCallId: string) {
  return {
    exec: async (command, cwd, { onData, signal, timeout, env }) => {
      checkTimeout(timeout);
      if (signal?.aborted) throw new Error("aborted");
      const port = processPort();
      const reservation = reserve(ctx.sessionManager.getSessionId());
      const { logPath, nonce } = reservation;
      // Pi's environment as the delegate resolved it, PI_* variables included.
      const sessionEnv: Record<string, string> = {};
      for (const key of SESSION_ENV_KEYS) if (env?.[key] !== undefined) sessionEnv[key] = env[key];
      const shell = env === undefined ? undefined : { ...resolveShell(), env };
      let pid: number;
      try {
        pid = await launchGroup({ command, cwd, logPath, nonce, shell, sessionEnv });
      } catch (error) {
        debugError("foreground-launch", error, { command });
        release(reservation);
        throw error;
      }
      const startedAt = Date.now();
      const foregroundStartedAt = performance.now();
      const timeoutMs = timeout === undefined ? undefined : timeout * 1000;
      const task = makeTask(reservation, {
        command,
        cwd,
        pid,
        startedAt,
        ownerSessionId: ctx.sessionManager.getSessionId(),
        keepAlive: run.keepAlive,
      });
      let position = 0;
      // `waitFor` is matched on the stripped output as it arrives. `tail` is the last
      // `waitFor.length - 1` stripped characters, so a match can span two reads.
      // ponytail: an escape sequence split across two reads leaves its first half in the text; a full-line split is the usual case, add a held-back ESC tail if it matters.
      const decoder = new NodeStringDecoder.StringDecoder("utf8");
      let tail = "";
      const scan = (chunk: Buffer) => {
        const { waitFor } = run;
        if (waitFor === undefined || run.matched) return;
        const text = tail + sanitize(decoder.write(chunk));
        if (text.includes(waitFor)) run.matched = true;
        else tail = text.slice(Math.max(0, text.length - (waitFor.length - 1)));
      };
      /** Feed everything new in the log (the marker cut out) to `onData`; the marker's exit code once it has appeared. */
      const pump = (last = false, tailOnly = false) => {
        let view: View;
        try {
          view = openView(task);
        } catch (error) {
          debugError("foreground-view", error, taskFields(task));
          return { code: undefined, remaining: false };
        }
        try {
          if (tailOnly) position = Math.max(position, view.size - OUTPUT_CHUNK_BYTES);
          const end = Math.min(view.size, position + OUTPUT_CHUNK_BYTES);
          if (end > position) {
            const data = view.read(position, end);
            const keep =
              view.marker === undefined ? heldBack(data, nonce, last && end === view.size) : 0;
            if (data.length > keep) {
              onData(data.subarray(0, data.length - keep));
              scan(data.subarray(0, data.length - keep));
            }
            position += data.length - keep;
          }
          return { code: view.marker?.code, remaining: end < view.size };
        } finally {
          view.close();
        }
      };
      return new Promise((resolve, reject) => {
        let done = false;
        const handle: ForegroundRun = {
          command,
          startedAt,
          promote: (reason = "action") => check(reason),
          toolCallId,
        };
        let timer: ReturnType<typeof setTimeout> | undefined;
        let lateTimer: ReturnType<typeof setTimeout> | undefined;
        let exitCode: number | null = null;
        const poll: ReturnType<typeof setInterval> = setInterval(check, LOG_POLL_MS);
        const finish = (settle: () => void) => {
          if (done) return;
          done = true;
          clearInterval(poll);
          clearTimeout(timer);
          clearTimeout(lateTimer);
          getRegistry().foreground.delete(handle);
          signal?.removeEventListener("abort", onAbort);
          settle();
        };
        /** The command is over: drop its log, give its id back, and settle. */
        const ended = (settle: () => void) =>
          finish(() => {
            forgetGroup(pid);
            NodeFS.rmSync(logPath, { force: true });
            release(reservation);
            settle();
          });
        function check(requested?: "action" | "steer"): boolean {
          if (done) return false;
          try {
            if (overLogLimit(task)) {
              stop(new Error(`Command exceeded the ${logLimitBytes()} byte log limit`));
              return false;
            }
            // Liveness first: the wrapper writes the marker before it exits.
            const alive = port.pidAlive(pid);
            const before = position;
            const exit = pump();
            if (exit.code !== undefined) {
              // Allow inherited descriptors to produce late output. Each write
              // restarts the grace period, and the exit marker clears the hint.
              exitCode = exit.code;
              if (exit.remaining) {
                clearTimeout(lateTimer);
                lateTimer = undefined;
              } else if (position > before || lateTimer === undefined) {
                clearTimeout(lateTimer);
                lateTimer = setTimeout(() => ended(() => resolve({ exitCode })), LATE_GRACE_MS);
              }
            } else if (!alive) {
              // Gone without a marker: whatever it wrote last is still output.
              const last = pump(true);
              if (!last.remaining) ended(() => resolve({ exitCode: last.code ?? null }));
            } else if (exitCode === null) {
              const elapsedMs = performance.now() - foregroundStartedAt;
              if (timeoutMs !== undefined && elapsedMs >= timeoutMs) {
                stop(new Error(`timeout:${timeout}`));
                return false;
              }
              const reason = run.matched ? "waitFor" : requested;
              if (reason !== undefined && getRegistry().groups.has(pid)) {
                return promote(reason, elapsedMs);
              }
            }
          } catch (error) {
            ended(() => reject(error));
          }
          return false;
        }
        /** Stop the command's group at once, as Pi's own bash does, then settle with `error`. */
        const stop = (error: Error) => {
          if (done) return;
          finish(() => {
            forgetGroup(pid);
            killGroupNow(pid).then(
              () => {
                try {
                  pump(true, true);
                } catch (error) {
                  debugError("foreground-stop-pump", error, taskFields(task));
                  // the log is gone: nothing more to show
                }
                NodeFS.rmSync(logPath, { force: true });
                release(reservation);
                reject(error);
              },
              (killError) => {
                debugError("foreground-stop-kill", killError, taskFields(task));
                reject(killError);
              },
            );
          });
        };
        function onAbort() {
          stop(new Error("aborted"));
        }
        /** The one promotion path: register the live process as a task and end `exec` so the delegate returns. */
        function promote(reason: PromotionReason, elapsedMs: number) {
          const exit = pump(true);
          if (done || exit.code !== undefined) return false;
          debug("promote", { ...taskFields(task), by: reason, elapsedMs });
          finish(() => {
            // The call shows the output up to here; `bash_output` goes on after it.
            task.readPosition = position;
            task.promotedLogOffset = position;
            if (timeoutMs !== undefined) task.deadline = startedAt + timeoutMs;
            if (waitForExit(reason, run.waitFor)) task.awaited = true;
            task.toolCallId = toolCallId;
            run.promotion = { task: adopt(task), elapsedMs, reason };
            resolve({ exitCode: 0 });
          });
          return true;
        }
        getRegistry().foreground.add(handle);
        getRegistry().onChange?.();
        if (timeoutMs !== undefined)
          timer = setTimeout(() => stop(new Error(`timeout:${timeout}`)), timeoutMs);
        // An abort that came while the process was being spawned is still an abort.
        if (signal?.aborted) onAbort();
        else signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
  } satisfies BashOperations;
}

/** Pi's "Full output: <temp file>" footer names a file that stops growing at promotion; point at the task's log instead, noting that gzip renames it on completion. */
function retarget(text: string, piFile: string, task: Task): string {
  return text.replace(
    `Full output: ${piFile}]`,
    `Full output so far: ${task.logPath}; it is gzipped to ${task.logPath}.gz once the task ends. bash_output ${task.id} continues after this.]`,
  );
}

/** The text a `background: true` call answers with. */
export function startedText(id: string, held: boolean): string {
  return `Started background task ${id}. ${backgroundText(id, held)}`;
}

/** The text a promoted call answers with. */
export function promotedText(
  promotion: Pick<Promotion, "elapsedMs" | "reason"> & {
    readonly task: Pick<Task, "id" | "deadline">;
  },
  run: Pick<Run, "waitFor" | "matched">,
  output: string,
): string {
  const { elapsedMs, reason, task } = promotion;
  const seconds = Math.round(elapsedMs / 100) / 10;
  const explanation = {
    waitFor: `"${run.waitFor}" appeared after ${seconds} s`,
    steer: `A queued message moved this command to the background after ${seconds} s`,
    action: `The user moved this command to the background after ${seconds} s`,
  }[reason];
  return (
    `${explanation}. The command is still running as background task ${task.id}. ` +
    (task.deadline === undefined ? "" : "The original timeout still applies. ") +
    "Do not run it again or start a sleep in its place. " +
    backgroundText(task.id, waitForExit(reason, run.waitFor)) +
    (run.waitFor !== undefined && !run.matched
      ? ` "${run.waitFor}" has not appeared in the output so far.`
      : "") +
    "\n\n" +
    `Output so far:\n${output === "(no output)" ? "" : output}`
  );
}

export async function runForeground(
  toolCallId: string,
  params: {
    command: string;
    timeout?: number | undefined;
    waitFor?: string | undefined;
    keepAlive?: boolean | undefined;
  },
  signal: AbortSignal | undefined,
  onUpdate: Parameters<ReturnType<typeof createBashToolDefinition>["execute"]>[3],
  ctx: ExtensionToolContext,
) {
  const { waitFor, keepAlive, command, timeout } = params;
  const piParams = { command, ...(timeout === undefined ? {} : { timeout }) };
  if (waitFor === "") throw new Error("waitFor must not be empty.");
  const run: Run = { promotion: undefined, waitFor, keepAlive, matched: false };
  const neverAppeared = `"${waitFor}" never appeared in the output.`;
  const delegate = createBashToolDefinition(ctx.cwd, {
    operations: operations(ctx, run, toolCallId),
  });
  let result: Awaited<ReturnType<typeof delegate.execute>>;
  try {
    result = await delegate.execute(toolCallId, piParams, signal, onUpdate, ctx);
  } catch (error) {
    // Pi's bash throws its output with the status (aborted, timed out, no exit code).
    if (error instanceof Error) {
      error.message = sanitize(error.message);
      if (waitFor !== undefined && !run.matched) error.message += `\n\n${neverAppeared}`;
    }
    throw error;
  }
  // Pi's bash hands the agent the output as the command wrote it; strip it as Pi does
  // for the user's `!` commands. Its own temp file and the task's log stay raw.
  result = {
    ...result,
    content: result.content.map((part) =>
      part.type === "text" ? { ...part, text: sanitize(part.text) } : part,
    ),
  };
  // The full output programmatic callers (codemode scripts) receive.
  const structured = (result as { structuredContent?: { output?: unknown | undefined } })
    .structuredContent;
  if (typeof structured?.output === "string")
    result = {
      ...result,
      structuredContent: { ...structured, output: sanitize(structured.output) },
    } as typeof result;
  if (run.promotion === undefined) {
    if (waitFor === undefined || run.matched) return result;
    const last = result.content.findLastIndex((part) => part.type === "text");
    const content = result.content.map((part, i) =>
      i === last && part.type === "text"
        ? { ...part, text: `${part.text}\n\n${neverAppeared}` }
        : part,
    );
    return { ...result, content };
  }
  const { task, elapsedMs } = run.promotion;
  let output = result.content[0]?.type === "text" ? result.content[0].text : "";
  const piFile = result.details?.fullOutputPath;
  if (piFile !== undefined) {
    output = retarget(output, piFile, task);
    NodeFS.rmSync(piFile, { force: true }); // frozen at promotion; the task's log is the live copy
  }
  const content = [{ type: "text" as const, text: promotedText(run.promotion, run, output) }];
  const sanitized = (result as { structuredContent?: Record<string, unknown> }).structuredContent;
  if (sanitized === undefined) return { content, details: undefined };
  // Pi's exit code is the 0 `exec` resolved with at promotion, not the command's: drop it.
  const { exit_code: _, ...rest } = sanitized;
  return {
    content,
    details: undefined,
    structuredContent: {
      ...rest,
      ...(rest.full_output_path === undefined ? {} : { full_output_path: task.logPath }),
      wall_time_seconds: Math.round(elapsedMs / 100) / 10,
      task_id: task.id,
      t3_background: true,
    },
  };
}
