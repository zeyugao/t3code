// oxlint-disable effecttsgo/global-date,effecttsgo/global-timers -- this source executes inside Pi, without Effect.
// The task registry, kept on `globalThis` because Pi loads extensions with
// `moduleCache: false`: module state does not survive `/reload`, this does.
// It holds the 2 s poller, the 250 ms log-limit check, and the current `pi` and
// context, which each load refreshes.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { debug, debugError, exitFields, taskFields } from "./debug.ts";
import type * as NodeStringDecoder from "node:string_decoder";
import type { ForegroundRun } from "./foreground.ts";
import { removeHold } from "./holds.ts";
import { COMPLETION_HANDOFF_MS, type KeepaliveControl, reportProcessHold } from "./keepalive.ts";
import { killGroup, killGroupNow } from "./kill.ts";
import type { LaunchOptions } from "./launch.ts";
import { appendLimitMarker, gzipLog, overLogLimit } from "./logs.ts";
import { locateMarker, type Marker } from "./logview.ts";
import { sendCompletion } from "./notify.ts";
import { processPort } from "./port.ts";
import type { Watch } from "./watch.ts";
import { finalizeOutput, type OutputState, outputPending, pumpOutput } from "./watch-events.ts";

const KEY = Symbol.for("t3-pi-background-bash.registry");
/** How often the poller looks at running tasks. */
const POLL_MS = 2000;
/** How often the stat-only log-limit check runs: fast enough that a runaway writes little past the limit. */
const LOG_LIMIT_MS = 250;
/** Failed log reads in a row, with the pid dead, after which the exit is called unknown. */
const READ_FAILURES_LIMIT = 5;

/** `killed` carries a `reason`; the rest end by themselves. */
export type TaskState = "running" | "exited" | "exit-unknown" | "killed";

/**
 * Why the registry killed a task. A kill takes the wrapper down with the group, so
 * no marker is written: the registry records the reason itself, and the log's
 * marker stays digits-only.
 */
export type KillReason = "killed by agent" | "killed by user" | "timed out" | "log limit passed";

export type Task = {
  id: string;
  ownerSessionId: string;
  terminalToken: string;
  terminalObserved: boolean;
  /** Included in any request, even one later aborted; distinct from committed observation. */
  terminalSeen?: boolean;
  /** Bounded completion payload for a lost custom-steer retry. */
  completion?: { content: string; sent: boolean; rearm?: boolean } | undefined;
  holdId?: string | undefined;
  keepAlive?: boolean | undefined;
  keepAliveUntil?: number | undefined;
  killCallId?: string;
  watch?: Watch;
  command: string;
  cwd: string;
  logPath: string;
  pid: number;
  /** Random per task; only the wrapper knows it, so only its marker line counts. */
  nonce: string;
  /** Where the marker was found, once it has been. */
  marker?: Marker;
  /** Where the poller wrote the log-limit marker, so the view can cut it out. */
  limitMarker?: { start: number; end: number };
  /** Where the next marker search starts in the log. */
  scanFrom: number;
  startedAt: number;
  endedAt?: number;
  state: TaskState;
  exitCode?: number | undefined;
  /** Set when `state` is `killed`. */
  reason?: KillReason | undefined;
  /** When the poller kills the task: `startedAt` plus the background call's `timeout`. */
  deadline?: number | undefined;
  /** The group kill in progress, so a second request joins it. */
  killing?: Promise<"killed" | "gone" | "stuck"> | undefined;
  /** The kill of what an ended task left running, so a second request joins it. */
  clearing?: Promise<Leftovers> | undefined;
  /** Where `bash_output` will next read; the completion tail never moves it. */
  readPosition: number;
  notified: boolean;
  /** Consecutive polls that failed to read the log for a reason other than it being missing. */
  readFailures: number;
  /** The `bash` call that started the task or was moved into it, whose row shows its timer. */
  toolCallId?: string;
  promotedLogOffset?: number;
  awaited?: boolean;
  needsUserAction?: boolean;
  stopFailed?: boolean;
};

type Registry = KeepaliveControl & {
  onChange?: (() => void) | undefined;
  tasks: Map<string, Task>;
  liveLogCursors: WeakMap<Task, { pos: number; decoder: NodeStringDecoder.StringDecoder }>;
  nextId: number;
  pi?: ExtensionAPI | undefined;
  ctx?: ExtensionContext | undefined;
  poller?: ReturnType<typeof setInterval> | undefined;
  /** The fast log-limit check; separate from the poller so the limit barely overshoots. */
  limitTimer?: ReturnType<typeof setInterval> | undefined;
  /** Wrapper pids of every group launched here and not yet given up, for the session-end kill. */
  groups: Set<number>;
  /** Pids whose group the poller saw empty after the marker: never signal these again (the pid may be reused). */
  emptyGroups: Set<number>;
  /** One gate per spawn under way; it opens once the spawn's pid is in `groups`. */
  launching: Set<Promise<void>>;
  /** Foreground calls in flight. Here, not in `foreground.ts`, so a reloaded copy of it sees them. */
  foreground: Set<ForegroundRun>;
  output?: OutputState | undefined;
};

/** What became of the processes an ended task left in its group. */
export type Leftovers = "none" | "stopped" | "stuck";

/** The one registry of this Pi process. */
export function getRegistry(): Registry {
  const holder = globalThis as unknown as Record<symbol, Registry | undefined>;
  const registry = (holder[KEY] ??= {
    tasks: new Map(),
    liveLogCursors: new WeakMap(),
    nextId: 1,
    groups: new Set(),
    emptyGroups: new Set(),
    launching: new Set(),
    foreground: new Set(),
  });
  // A registry left by an older copy of the extension may lack later fields.
  registry.liveLogCursors ??= new WeakMap();
  registry.groups ??= new Set();
  registry.emptyGroups ??= new Set();
  registry.launching ??= new Set();
  registry.foreground ??= new Set();
  return registry;
}

/**
 * Start a task through the process port and remember its group for the session-end kill.
 * The gate lets `endSession` wait for a spawn under way and then kill it too.
 */
export async function launchGroup(options: LaunchOptions): Promise<number> {
  const registry = getRegistry();
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  registry.launching.add(gate);
  try {
    const pid = await processPort().launch(options);
    registry.groups.add(pid);
    return pid;
  } finally {
    registry.launching.delete(gate);
    open();
  }
}

/** Stop remembering a group for the session-end kill: the foreground call it led ended (leftovers, if any, are no longer tracked, as with Pi's own bash). */
export function forgetGroup(pid: number): void {
  getRegistry().groups.delete(pid);
}

/**
 * The session is over (quit, new, resume, fork; not reload): kill the group of every task,
 * finished ones included since a `server &` outlives its command, and of every foreground
 * command in flight, after any spawn under way has resolved. The tasks are then forgotten:
 * they belonged to the session that ended, and their completion is never reported.
 */
export async function endSession(): Promise<void> {
  const registry = getRegistry();
  stopTimers(registry);
  registry.pi = undefined;
  registry.processHoldHost = undefined;
  registry.keepaliveIdleSince = undefined;
  registry.completionWakesPaused = undefined;
  registry.keepaliveLastAttemptFailed = undefined;
  while (registry.launching.size > 0) await Promise.all(registry.launching);
  const tasks = [...registry.tasks.values()];
  // No completion may leak into the next session from a kill still in flight
  // (a /bg pick or a deadline kill), so mark every task reported before clearing.
  for (const task of tasks) {
    task.notified = true;
    if (task.holdId !== undefined) {
      try {
        removeHold(task.ownerSessionId, task.holdId);
      } catch (error) {
        debugError("hold-cleanup", error, { task: task.id });
      }
    }
  }
  registry.output = undefined;
  const pids = new Set(
    [...registry.groups, ...tasks.map((task) => task.pid)].filter(
      (pid) => !registry.emptyGroups.has(pid),
    ),
  );
  registry.groups.clear();
  registry.emptyGroups.clear();
  registry.tasks.clear();
  registry.ctx = undefined;
  debug("session-end", { tasks: tasks.length, groups: [...pids] });
  const killed = await Promise.allSettled([...pids].map((pid) => killGroup(pid)));
  for (const result of killed)
    if (result.status === "rejected") debugError("session-end-kill", result.reason);
}

export function suspendRegistry(): void {
  const registry = getRegistry();
  // Reload may remove the extension; keep enforcing limits on jobs it already started.
  registry.ctx = undefined;
  registry.pi = undefined;
  registry.processHoldHost = undefined;
}

export function attach(pi: ExtensionAPI): void {
  const registry = getRegistry();
  registry.pi = pi;
  // Existing timers can still run callbacks from the previous extension version.
  stopTimers(registry);
  startPollerIfNeeded(registry);
}

/** The context the footer is drawn through. */
export function setContext(ctx: ExtensionContext): void {
  getRegistry().ctx = ctx;
}

/** Recovery may create pending delivery after the last running task stopped its timer. */
export function ensurePoller(): void {
  startPollerIfNeeded(getRegistry());
}

export function taskGroupActive(task: Task, registry = getRegistry()): boolean {
  if (registry.emptyGroups.has(task.pid)) return false;
  if (processPort().groupAlive(task.pid)) return true;
  registry.emptyGroups.add(task.pid);
  return false;
}

export function publishProcessHold(registry = getRegistry()): void {
  try {
    reportProcessHold(registry);
  } catch (error) {
    debugError("keepalive", error);
  }
}

export { makeTask, type Reservation, release, reserve, startTask } from "./task.ts";

/** Register a running task: it shows in the footer and the list, and the poller reports its end. */
export function adopt(task: Task): Task {
  const registry = getRegistry();
  registry.tasks.set(task.id, task);
  registry.onChange?.();
  publishProcessHold(registry);
  debug("task-start", { ...taskFields(task), cwd: task.cwd, deadline: task.deadline });
  startPollerIfNeeded(registry);
  return task;
}

function stopTimers(registry: Registry): void {
  if (registry.poller !== undefined) clearInterval(registry.poller);
  registry.poller = undefined;
  if (registry.limitTimer !== undefined) clearInterval(registry.limitTimer);
  registry.limitTimer = undefined;
}

function stopLimitTimer(registry: Registry): void {
  if (registry.limitTimer !== undefined) clearInterval(registry.limitTimer);
  registry.limitTimer = undefined;
}

function startPollerIfNeeded(registry: Registry): void {
  if (registry.poller === undefined && hasPending(registry)) {
    registry.poller = setInterval(() => poll(registry), POLL_MS);
    registry.poller.unref();
  }
  if (
    registry.limitTimer === undefined &&
    [...registry.tasks.values()].some((task) => taskGroupActive(task, registry))
  ) {
    registry.limitTimer = setInterval(() => checkLogLimits(registry), LOG_LIMIT_MS);
    registry.limitTimer.unref();
  }
}

/** A stat-only check, faster than the poller, so a runaway is killed just past the limit instead of a whole tick past it. */
function checkLogLimits(registry: Registry): void {
  let active = false;
  for (const task of registry.tasks.values()) {
    if (!taskGroupActive(task, registry)) continue;
    active = true;
    if (task.killing === undefined && overLogLimit(task)) {
      killForLogLimit(registry, task).catch((error) =>
        debugError("log-limit-kill", error, taskFields(task)),
      );
    }
  }
  if (!active) stopLimitTimer(registry);
}

function hasPending(registry: Registry): boolean {
  return (
    outputPending() ||
    [...registry.tasks.values()].some(
      (task) => task.state === "running" || !task.notified || task.keepAliveUntil !== undefined,
    )
  );
}

/** Settle a running task if its marker appeared or its pid is gone. Updates the footer; never reports. */
function refresh(registry: Registry, task: Task): void {
  if (task.state !== "running") return;
  // Liveness first: the wrapper writes the marker before it exits, so a
  // dead pid with no marker after this read really is an unknown exit.
  const alive = processPort().pidAlive(task.pid);
  let marker: Marker | undefined;
  let unreadable = false;
  try {
    marker = locateMarker(task);
    task.readFailures = 0;
  } catch (error) {
    debugError("locate-marker", error, {
      ...taskFields(task),
      alive,
      failures: task.readFailures + 1,
    });
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      // A missing log means the exit can no longer be known. Any other failure may pass:
      // wait it out while the pid lives, and give up only after several in a row with it dead.
      task.readFailures++;
      if (alive || task.readFailures < READ_FAILURES_LIMIT) return;
    }
    unreadable = true;
  }
  if (marker === undefined && alive && !unreadable) return;
  task.endedAt = Date.now();
  task.state = marker === undefined ? "exit-unknown" : "exited";
  task.exitCode = marker?.code;
  // A group known empty can no longer hold the wrapper's pid: record it so a
  // later session-end kill or leftover kill never signals a pid the OS has reused. A
  // leftover group keeps the pid, so tasks with leftovers stay covered.
  if (marker !== undefined && !processPort().groupAlive(task.pid))
    registry.emptyGroups.add(task.pid);
  registry.onChange?.();
  debug("task-exit", { ...exitFields(task), by: "poller" });
}

/** One task's tick: settle it, enforce its deadline and the log limit, then report it if it ended and is unreported. */
function pollTask(registry: Registry, task: Task): void {
  if (task.killing !== undefined) return; // the kill reports it
  refresh(registry, task);
  if (task.state === "running") {
    if (overLogLimit(task)) {
      // still running: the next tick asks again
      killForLogLimit(registry, task).catch((error) =>
        debugError("log-limit-kill", error, taskFields(task)),
      );
      return;
    }
    if (task.deadline !== undefined && Date.now() >= task.deadline) {
      debug("deadline", { ...taskFields(task), deadline: task.deadline });
      // still running: the next tick asks again
      killTask(task, "timed out", { notify: true }).catch((error) =>
        debugError("deadline-kill", error, taskFields(task)),
      );
    }
    return;
  }
  notifyOnce(registry, task);
}

// An ended task can still own live descendants. Clear those without rewriting
// its exit status. Explicit stop callers receive the result directly.
export async function killTask(
  task: Task,
  reason: KillReason,
  options: { notify: boolean },
): Promise<"finished" | "gone" | "killed" | "stuck" | "cleared" | "leftover-stuck"> {
  const registry = getRegistry();
  debug("kill-request", {
    ...taskFields(task),
    reason,
    notify: options.notify,
    joined: task.killing !== undefined,
  });
  if (task.killing === undefined) {
    refresh(registry, task);
    if (task.state !== "running") {
      if (!options.notify) task.notified = true;
      // An ended task's command may have left processes in its group.
      task.clearing ??= stopLeftovers(task).finally(() => {
        task.clearing = undefined;
      });
      const left = await task.clearing;
      debug("kill", { ...exitFields(task), reason, leftovers: left });
      return left === "none" ? "finished" : left === "stopped" ? "cleared" : "leftover-stuck";
    }
    const stopping = stopGroup(registry, task, reason, options.notify);
    task.killing = stopping;
    const clear = () => {
      task.killing = undefined;
    };
    stopping.then(clear, clear);
  }
  if (!options.notify) task.notified = true;
  return task.killing;
}

/** Stop what an ended task left in its process group. The task's own state is not touched: it did end when it says. */
async function stopLeftovers(task: Task): Promise<Leftovers> {
  // A group the poller already saw empty is skipped outright: its pid may have
  // been reused by an unrelated group, which must not be signalled.
  if (getRegistry().emptyGroups.has(task.pid) || !processPort().groupAlive(task.pid)) return "none";
  // The wrapper writes the marker just before it exits, and Linux counts it until
  // Node reaps it, so the group may hold only the wrapper. Give it up to 200 ms to go.
  for (let i = 0; i < 20 && processPort().pidAlive(task.pid); i++)
    await new Promise((r) => setTimeout(r, 10));
  if (!processPort().groupAlive(task.pid)) return "none";
  const how = await killGroup(task.pid);
  return how === "gone" ? "none" : how === "stopped" ? "stopped" : "stuck";
}

async function stopGroup(
  registry: Registry,
  task: Task,
  reason: KillReason,
  notify: boolean,
): Promise<"killed" | "gone" | "stuck"> {
  const how = await killGroup(task.pid);
  task.endedAt = Date.now();
  if (how === "gone") {
    task.state = "exit-unknown";
  } else {
    task.state = "killed";
    task.reason = reason;
  }
  task.stopFailed = how === "stuck";
  registry.onChange?.();
  debug("kill", { ...exitFields(task), reason, outcome: how });
  if (notify) {
    try {
      notifyOnce(registry, task);
    } catch (error) {
      debugError("notify", error, taskFields(task));
      // a later tick retries the message
    }
  }
  return how === "stopped" ? "killed" : how;
}

// Kill the group before writing the limit marker to suppress further writes.
// Preserve the exit code if the wrapper wrote its own marker before the kill.
async function killForLogLimit(
  registry: Registry,
  task: Task,
): Promise<"killed" | "gone" | "stuck"> {
  const stopping = (async () => {
    const how = await killGroupNow(task.pid);
    // Kill first, so whatever the command writes while dying stays before the marker.
    try {
      appendLimitMarker(task);
    } catch (error) {
      debugError("limit-marker", error, taskFields(task));
      // the marker could not be written (EACCES, ENOSPC); the reason must survive without it
    }
    task.endedAt = Date.now();
    // The command may have written its exit marker while the kill was in flight.
    let marker: Marker | undefined;
    try {
      marker = locateMarker(task);
    } catch (error) {
      debugError("locate-marker", error, taskFields(task));
      marker = undefined; // an unreadable log cannot supply one
    }
    if (marker !== undefined) {
      task.state = "exited";
      task.exitCode = marker.code;
      task.reason = "log limit passed";
    } else if (how === "gone") {
      task.state = "exit-unknown";
    } else {
      task.state = "killed";
      task.reason = "log limit passed";
    }
    // A group known empty must never be signalled again: the pid may be reused.
    if (how !== "stuck") registry.emptyGroups.add(task.pid);
    registry.onChange?.();
    debug("kill", { ...exitFields(task), reason: "log limit passed", outcome: how });
    try {
      notifyOnce(registry, task);
    } catch (error) {
      debugError("notify", error, taskFields(task));
      // a later tick retries the message
    }
    return how === "gone" ? "gone" : how === "stuck" ? "stuck" : "killed";
  })();
  task.killing = stopping;
  const clear = () => {
    task.killing = undefined;
  };
  stopping.then(clear, clear);
  return stopping;
}

/** One poller tick. A failure in one task never stops the others or the timer. */
function poll(registry: Registry): void {
  for (const task of registry.tasks.values()) {
    try {
      pollTask(registry, task);
    } catch (error) {
      debugError("poll", error, taskFields(task));
      // try again next tick
    }
  }
  const { ctx, pi } = registry;
  if (ctx === undefined || pi === undefined) {
    if (![...registry.tasks.values()].some((task) => task.state === "running")) {
      clearInterval(registry.poller);
      registry.poller = undefined;
    }
    return;
  }
  try {
    pumpOutput();
  } catch (error) {
    debugError("watch-delivery", error);
  }
  try {
    const now = performance.now();
    if (ctx.isIdle() && !ctx.hasPendingMessages()) {
      let holdExpired = false;
      for (const task of registry.tasks.values()) {
        if (task.keepAliveUntil !== undefined && task.keepAliveUntil <= now) {
          task.keepAliveUntil = undefined;
          holdExpired = true;
        }
      }
      if (holdExpired) publishProcessHold(registry);
    }
  } catch (error) {
    debugError("keepalive", error);
  }
  if (!hasPending(registry)) {
    clearInterval(registry.poller);
    registry.poller = undefined;
  }
}

export function deliverCompletion(task: Task): boolean {
  const registry = getRegistry();
  const { ctx, pi } = registry;
  if (!pi || !ctx || ctx.sessionManager.getSessionId() !== task.ownerSessionId) return false;
  const previous = task.keepAliveUntil;
  const triggerTurn = !registry.completionWakesPaused;
  // A later session_start hook can announce the host after sendMessage queues the wake.
  if (triggerTurn && task.keepAlive !== false && ctx.mode === "rpc") {
    task.keepAliveUntil = performance.now() + COMPLETION_HANDOFF_MS;
    publishProcessHold(registry);
  }
  try {
    sendCompletion(pi, task, triggerTurn);
    if (!triggerTurn && task.keepAlive !== false) {
      task.keepAliveUntil = undefined;
      publishProcessHold(registry);
    }
    return true;
  } catch (error) {
    task.keepAliveUntil = previous;
    throw error;
  }
}

/** Report the task's end once: the flag is set before the send, and reset when the send throws so a later tick retries. The log is gzipped only after the message really went out (Q21); a gzip failure leaves the plain log and must not resend the message. */
function notifyOnce(registry: Registry, task: Task): void {
  if (task.notified || registry.ctx === undefined || registry.pi === undefined) return;
  task.notified = true;
  try {
    finalizeOutput(task);
    if (!deliverCompletion(task)) {
      task.notified = false;
      return;
    }
    if (registry.keepaliveIdleSince !== undefined) registry.keepaliveIdleSince = performance.now();
  } catch (error) {
    task.notified = false;
    throw error;
  }
  // Gzip only after the message is out (Q21). A group that is still alive (a
  // `stuck` group, or a child the command left) may still write to the log, so
  // leave it plain; the 7-day cleanup handles it.
  if (!processPort().groupAlive(task.pid))
    void gzipLog(task).catch((error) => debugError("gzip", error, taskFields(task)));
}
