// oxlint-disable effecttsgo/global-timers -- this source executes inside Pi.
import * as NodeNet from "node:net";
import * as NodeStringDecoder from "node:string_decoder";
import { debugError } from "./debug.ts";
import { openView } from "./logview.ts";
import { sendCompletion } from "./notify.ts";
import {
  getRegistry,
  killTask,
  publishProcessHold,
  taskGroupActive,
  type Task,
} from "./registry.ts";
import { removeHold } from "./holds.ts";
import {
  decodePiBashRequest,
  PI_BASH_HANDOFF_WIDGET,
  PI_BASH_ENDPOINT,
  PI_BASH_MAX_FRAME,
  PI_BASH_TOKEN,
  type PiBashEvent,
  type PiBashLogPage,
  type PiBashRequest,
  type PiBashTask,
} from "./protocol.ts";

const LOG_PAGE_BYTES = 16 * 1024;
const LIVE_INTERVAL_MS = 125;

function readPage(task: Task, before: number | undefined): PiBashLogPage {
  const view = openView(task);
  try {
    const end = Math.min(view.physicalSize, before ?? view.physicalSize);
    const start = Math.max(0, end - LOG_PAGE_BYTES);
    const logicalOffset = (offset: number) =>
      view.removed.reduce(
        (value, { start, end }) => value - Math.max(0, Math.min(offset, end) - start),
        offset,
      );
    const from = logicalOffset(start);
    const bytes = view.read(from, logicalOffset(end));
    let skip = 0;
    // The next earlier page must end at a UTF-8 character boundary.
    while (skip < bytes.length && (bytes[skip]! & 0xc0) === 0x80) skip++;
    let cursor = from + skip;
    for (const region of view.removed) {
      if (cursor >= region.start) cursor += region.end - region.start;
    }
    return {
      text: bytes.subarray(skip).toString("utf8"),
      before: start === 0 ? null : skip === bytes.length ? start : cursor,
    };
  } finally {
    view.close();
  }
}

export function openBashBridge(sessionId: string) {
  const endpoint = process.env[PI_BASH_ENDPOINT];
  const token = process.env[PI_BASH_TOKEN];
  if (endpoint === undefined || token === undefined) return;
  const registry = getRegistry();
  const peer = NodeNet.connect({ host: "127.0.0.1", port: Number(endpoint) });
  const seen = new Map<string, string>();
  const foreground = new Set<string>();
  const waking = new WeakSet<Task>();
  const reportedStops = new WeakSet<Task>();
  const cursors = registry.liveLogCursors;
  let live: ReturnType<typeof setTimeout> | undefined;
  let incoming = "";
  let flushing = false;
  const write = (event: PiBashEvent) => {
    if (peer.destroyed || peer.connecting) return false;
    peer.write(JSON.stringify(event) + "\n");
    return true;
  };

  function flush(mode: "live" | "await" | "ending" = "live") {
    const ending = mode === "ending";
    if (peer.destroyed || peer.connecting || flushing) return;
    if (mode === "live" && peer.writableLength > PI_BASH_MAX_FRAME) return schedule();
    flushing = true;
    clearTimeout(live);
    live = undefined;
    let hasWork = false;
    try {
      for (const call of registry.foreground) {
        hasWork = true;
        if (!foreground.has(call.toolCallId)) {
          foreground.add(call.toolCallId);
          write({ type: "foreground", toolCallId: call.toolCallId });
        }
      }
      for (const task of registry.tasks.values()) {
        const toolCallId = task.toolCallId;
        if (toolCallId === undefined || task.ownerSessionId !== sessionId) continue;
        const active = !ending && taskGroupActive(task, registry);
        // The exit is published before notifyOnce queues the completion in Pi.
        const wakePending =
          !ending &&
          task.state !== "running" &&
          !registry.completionWakesPaused &&
          (!task.notified || task.keepAliveUntil !== undefined);
        hasWork ||= active || wakePending;
        if (wakePending) waking.add(task);
        else if (waking.delete(task)) {
          // The socket can overtake agent_start. Acknowledge on the same stdout stream as the wake.
          registry.ctx?.ui?.setWidget(PI_BASH_HANDOFF_WIDGET, [sessionId, toolCallId]);
        }
        const state = ending && task.state === "running" ? "session-ended" : task.state;
        const detail = {
          toolCallId,
          id: task.id,
          state,
          startedAt: task.startedAt,
          ...(task.endedAt === undefined ? {} : { endedAt: task.endedAt }),
          ...(task.exitCode === undefined ? {} : { exitCode: task.exitCode }),
          ...(task.reason === undefined ? {} : { reason: task.reason }),
          awaited: task.awaited ?? task.holdId !== undefined,
          ...(task.needsUserAction ? { needsUserAction: true } : {}),
          keepAlive: task.keepAlive !== false,
          groupActive: active,
        } as const;
        const signature = JSON.stringify(detail);
        if (seen.get(task.id) !== signature) {
          seen.set(task.id, signature);
          let tail: string | undefined;
          let archive: PiBashTask["archive"] = {
            nonce: task.nonce,
            length: 0,
            removed: [],
            open: true,
          };
          if (state !== "running") {
            try {
              const view = openView(task);
              try {
                tail = view
                  .read(Math.max(0, view.size - LOG_PAGE_BYTES), view.size)
                  .toString("utf8");
                if (!active && !ending)
                  archive = {
                    nonce: task.nonce,
                    length: view.size,
                    removed: view.removed,
                  };
              } finally {
                view.close();
              }
            } catch {
              /* A removed log can still settle. */
            }
          }
          write({
            type: "task",
            task: {
              ...detail,
              ...(wakePending ? { wakePending: true } : {}),
              ...(tail === undefined ? {} : { tail }),
              archive,
            },
          });
        }
        if (state !== "running" && !active) {
          cursors.delete(task);
          continue;
        }
        let cursor = cursors.get(task);
        if (cursor === undefined) {
          cursor = {
            pos: task.promotedLogOffset ?? 0,
            decoder: new NodeStringDecoder.StringDecoder("utf8"),
          };
          cursors.set(task, cursor);
        }
        try {
          const view = openView(task);
          try {
            const end = Math.min(view.size, cursor.pos + LOG_PAGE_BYTES);
            if (end > cursor.pos && peer.writableLength <= PI_BASH_MAX_FRAME) {
              const text = cursor.decoder.write(view.read(cursor.pos, end));
              if (text) write({ type: "output", toolCallId, text });
              cursor.pos = end;
            }
          } finally {
            view.close();
          }
        } catch {
          /* A concurrent log rename is retried on the next tick. */
        }
      }
    } finally {
      flushing = false;
    }
    if (hasWork && !ending) schedule();
  }

  function schedule() {
    if (live !== undefined || peer.destroyed) return;
    live = setTimeout(() => {
      live = undefined;
      flush();
    }, LIVE_INTERVAL_MS).unref();
  }

  const changed = () => flush();
  registry.onChange = changed;
  peer.on("error", () => peer.destroy());
  peer.on("close", () => {
    clearTimeout(live);
    if (registry.onChange === changed) registry.onChange = undefined;
  });
  peer.once("connect", () => {
    write({ type: "hello", token, sessionId });
    flush();
  });

  async function run(request: PiBashRequest) {
    if (
      request.sessionId !== sessionId ||
      registry.ctx?.sessionManager.getSessionId() !== sessionId
    )
      throw new Error("Pi session changed.");
    if (request.type === "promote") {
      const call = [...registry.foreground].find((item) => item.toolCallId === request.toolCallId);
      if (!call?.promote(request.forSteer ? "steer" : "action"))
        throw new Error("The command is no longer running in the foreground.");
      return;
    }
    const task = registry.tasks.get(request.id);
    if (!task || task.ownerSessionId !== sessionId)
      throw new Error("No such task in this Pi session.");
    if (request.type === "read") return readPage(task, request.before);
    if (request.type === "await") {
      if (task.state !== "running") throw new Error("The command has already ended.");
      task.awaited = request.awaited;
      task.needsUserAction = request.awaited && request.needsUserAction === true;
      // Send the state ahead of its reply even when log streaming is backpressured.
      flush("await");
      return;
    }
    const outcome = await killTask(task, "killed by user", { notify: false });
    if (outcome === "stuck" || outcome === "leftover-stuck")
      throw new Error("The command left processes running.");
    if (task.holdId !== undefined) removeHold(sessionId, task.holdId);
    task.awaited = false;
    task.needsUserAction = false;
    publishProcessHold();
    if (
      request.report &&
      outcome === "killed" &&
      !reportedStops.has(task) &&
      registry.pi !== undefined &&
      registry.ctx?.sessionManager.getSessionId() === sessionId
    ) {
      try {
        sendCompletion(registry.pi, task, false);
        reportedStops.add(task);
      } catch (error) {
        debugError("notify", error, { task: task.id });
      }
    }
  }

  peer.setEncoding("utf8").on("data", (chunk: string) => {
    incoming += chunk;
    let end = incoming.indexOf("\n");
    while (end >= 0) {
      if (end > PI_BASH_MAX_FRAME) return peer.destroy();
      const line = incoming.slice(0, end);
      incoming = incoming.slice(end + 1);
      end = incoming.indexOf("\n");
      let request: PiBashRequest | undefined;
      try {
        request = decodePiBashRequest(JSON.parse(line));
      } catch {
        /* refuse malformed requests */
      }
      if (request === undefined) return peer.destroy();
      const { requestId } = request;
      void run(request).then(
        (page) => {
          if (request.type !== "await") flush();
          write({ type: "response", requestId, ok: true, ...(page === undefined ? {} : { page }) });
        },
        (error: unknown) => {
          flush();
          write({
            type: "response",
            requestId,
            ok: false,
            error: error instanceof Error ? error.message : "Pi task failed.",
          });
        },
      );
    }
    if (incoming.length > PI_BASH_MAX_FRAME) peer.destroy();
  });
  return (ending: boolean) => {
    if (ending) flush("ending");
    peer.end();
  };
}
