// oxlint-disable effecttsgo/node-builtin-import -- drives the Pi bridge with fixture logs and transport events.
import * as NodeEvents from "node:events";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { openBashBridge } from "./bridge.ts";
import { openView } from "./logview.ts";
import {
  PI_BASH_HANDOFF_WIDGET,
  PI_BASH_ENDPOINT,
  PI_BASH_MAX_FRAME,
  PI_BASH_TOKEN,
  type PiBashEvent,
} from "./protocol.ts";
import type { Task } from "./registry.ts";

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  killTask: vi.fn(),
  registry: vi.fn(),
}));

vi.mock("node:net", () => ({ connect: mocks.connect }));
vi.mock("./registry.ts", () => ({
  getRegistry: mocks.registry,
  killTask: mocks.killTask,
  publishProcessHold: vi.fn(),
  taskGroupActive: vi.fn(() => false),
}));

function commandTask(root: string, id: string): Task {
  return {
    id,
    ownerSessionId: "test-session",
    toolCallId: `call-${id}`,
    terminalToken: `terminal-${id}`,
    terminalObserved: false,
    command: `printf ${id}`,
    cwd: root,
    logPath: NodePath.join(root, `${id}.log`),
    pid: 123,
    nonce: "0".repeat(32),
    scanFrom: 0,
    startedAt: 0,
    endedAt: 1000,
    state: "running",
    readPosition: 0,
    notified: false,
    readFailures: 0,
  };
}

it("reports an individually stopped command to Pi once, without a wake, and leaves bulk stop silent", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-pi-bash-"));
  try {
    const individual = commandTask(root, "bg-1");
    const bulk = commandTask(root, "bg-2");
    const closing = commandTask(root, "bg-3");
    await NodeFSP.writeFile(individual.logPath, "stopped task output");
    await NodeFSP.writeFile(bulk.logPath, "bulk task output");
    await NodeFSP.writeFile(closing.logPath, "last task output");
    const sendMessage = vi.fn();
    const tasks = new Map([individual, bulk].map((task) => [task.id, task]));
    mocks.registry.mockReturnValue({
      tasks,
      foreground: new Set(),
      liveLogCursors: new WeakMap(),
      ctx: { sessionManager: { getSessionId: () => individual.ownerSessionId } },
      pi: { sendMessage },
    });

    const marked = Promise.withResolvers<void>();
    const allResponses = Promise.withResolvers<void>();
    const events: PiBashEvent[] = [];
    let responses = 0;
    const peer = Object.assign(new NodeEvents.EventEmitter(), {
      destroyed: false,
      connecting: false,
      writableLength: 0,
      setEncoding: () => peer,
      end: () => peer.emit("close"),
      write: (line: string) => {
        const event = JSON.parse(line) as PiBashEvent;
        events.push(event);
        if (event.type === "response" && event.requestId === "mark") marked.resolve();
        else if (event.type === "response" && ++responses === 3) allResponses.resolve();
      },
    });
    mocks.connect.mockReturnValue(peer);
    vi.stubEnv(PI_BASH_ENDPOINT, "12345");
    vi.stubEnv(PI_BASH_TOKEN, "test-token");
    const close = openBashBridge(individual.ownerSessionId);
    expect(close).toBeDefined();
    individual.awaited = true;
    peer.writableLength = PI_BASH_MAX_FRAME + 1;
    peer.emit("connect");
    peer.emit(
      "data",
      JSON.stringify({
        type: "await",
        requestId: "mark",
        sessionId: individual.ownerSessionId,
        id: individual.id,
        awaited: true,
        needsUserAction: true,
      }) + "\n",
    );
    await marked.promise;
    peer.writableLength = 0;
    expect(
      events.slice(
        0,
        events.findIndex((event) => event.type === "response"),
      ),
    ).toContainEqual({
      type: "task",
      task: expect.objectContaining({ id: individual.id, awaited: true, needsUserAction: true }),
    });

    const stopped = Promise.withResolvers<"killed">();
    mocks.killTask.mockReturnValue(stopped.promise);
    const request = (requestId: string, id: string, report?: true) =>
      JSON.stringify({
        type: "stop",
        sessionId: individual.ownerSessionId,
        requestId,
        id,
        report,
      }) + "\n";
    peer.emit("data", request("one", individual.id, true) + request("two", individual.id, true));
    peer.emit("data", request("all", bulk.id));
    for (const task of tasks.values()) {
      task.state = "killed";
      task.reason = "killed by user";
    }
    stopped.resolve("killed");
    await allResponses.promise;
    expect(individual).toMatchObject({ awaited: false, needsUserAction: false });

    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        content: expect.stringContaining("stopped task output"),
        details: expect.objectContaining({ id: individual.id, state: "killed" }),
      }),
      { deliverAs: "steer", triggerTurn: false },
    );

    tasks.set(closing.id, closing);
    peer.writableLength = PI_BASH_MAX_FRAME + 1;
    close?.(true);
    expect(events).toContainEqual({
      type: "task",
      task: expect.objectContaining({
        id: closing.id,
        state: "session-ended",
        tail: "last task output",
        archive: expect.objectContaining({ open: true, nonce: closing.nonce }),
      }),
    });
  } finally {
    vi.unstubAllEnvs();
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it("reads only snapshotted bytes when the exit marker was discovered after the snapshot", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-pi-bash-"));
  try {
    const task = commandTask(root, "bg-1");
    const output = Buffer.from("output written before the marker\n");
    task.marker = { start: output.length + 20, end: output.length + 72, code: 0 };
    await NodeFSP.writeFile(task.logPath, output);
    const view = openView(task);
    try {
      expect(view.size).toBe(output.length);
      expect(view.read(0, view.size)).toEqual(output);
    } finally {
      view.close();
    }
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

it("hands off simultaneous exits separately without replaying command output", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-pi-handoff-"));
  const first = commandTask(root, "bg-1");
  const second = commandTask(root, "bg-2");
  const stopped = commandTask(root, "bg-3");
  const setWidget = vi.fn();
  const registry = {
    ctx: { ui: { setWidget } },
    tasks: new Map([first, second, stopped].map((task) => [task.id, task])),
    foreground: new Set(),
    liveLogCursors: new WeakMap(),
    onChange: undefined as (() => void) | undefined,
  };
  mocks.registry.mockReturnValue(registry);
  const events: PiBashEvent[] = [];
  const peer = Object.assign(new NodeEvents.EventEmitter(), {
    setEncoding: () => peer,
    write: (line: string) => events.push(JSON.parse(line)),
  });
  mocks.connect.mockReturnValue(peer);
  vi.stubEnv(PI_BASH_ENDPOINT, "12345");
  vi.stubEnv(PI_BASH_TOKEN, "test-token");
  try {
    openBashBridge(first.ownerSessionId);
    second.keepAlive = false;
    first.state = second.state = "exited";
    stopped.state = "killed";
    stopped.notified = true;
    peer.emit("connect");
    expect(events.filter((event) => event.type === "task" && event.task.wakePending)).toHaveLength(
      2,
    );
    first.notified = second.notified = true;
    first.keepAliveUntil = 30_000;
    registry.onChange?.();
    first.keepAliveUntil = undefined;
    registry.onChange?.();
    expect(events).toHaveLength(4);
    expect(setWidget.mock.calls).toEqual([
      [PI_BASH_HANDOFF_WIDGET, [second.ownerSessionId, second.toolCallId]],
      [PI_BASH_HANDOFF_WIDGET, [first.ownerSessionId, first.toolCallId]],
    ]);
  } finally {
    peer.emit("close");
    vi.unstubAllEnvs();
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
