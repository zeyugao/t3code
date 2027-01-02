// oxlint-disable effecttsgo/node-builtin-import -- the fake process port writes to the same logs as a real command.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vite-plus/test";
import { runForeground } from "./foreground.ts";
import type { LaunchOptions } from "./launch.ts";
import { markerNeedle } from "./logview.ts";
import { readOutput } from "./output.ts";
import { endSession, getRegistry } from "./registry.ts";

const port = vi.hoisted(() => ({
  launch: vi.fn<(options: LaunchOptions) => Promise<number>>(),
  groupAlive: vi.fn(() => true),
  pidAlive: vi.fn(() => true),
  signalGroup: vi.fn(() => false),
}));

vi.mock("./port.ts", () => ({ processPort: () => port }));

it.each([
  { timeout: 900, outcome: "manual move" },
  { timeout: 900, outcome: "steer" },
  { timeout: 900, outcome: "steer before readiness" },
  { timeout: 600, outcome: "timeout" },
  { timeout: 900, outcome: "exit" },
])(
  "keeps the command in the foreground until $outcome with a $timeout s timeout",
  async ({ timeout, outcome }) => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-pi-foreground-"));
    vi.stubEnv("T3_PI_BASH_LOG_ROOT", root);
    vi.useFakeTimers({
      toFake: ["Date", "performance", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
    });
    const launched = Promise.withResolvers<LaunchOptions>();
    port.launch.mockReset().mockImplementation(async (options) => {
      NodeFS.writeFileSync(options.logPath, "Build started\n");
      launched.resolve(options);
      return 123;
    });
    port.signalGroup.mockClear();
    const controller = new AbortController();
    let settled = false;
    const ctx = {
      cwd: root,
      sessionManager: { getSessionId: () => "foreground-test", getSessionFile: () => undefined },
    } as ExtensionToolContext;
    try {
      const result = runForeground(
        "build",
        {
          command: "build",
          timeout,
          ...(outcome === "steer before readiness" ? { waitFor: "ready" } : {}),
        },
        controller.signal,
        undefined,
        ctx,
      ).then(
        (value) => {
          settled = true;
          return { value };
        },
        (error: unknown) => {
          settled = true;
          return { error };
        },
      );
      const { logPath, nonce } = await Promise.race([
        launched.promise,
        result.then((outcome) => {
          throw new Error("Foreground call settled before launching", { cause: outcome });
        }),
      ]);
      await vi.advanceTimersByTimeAsync(599_999);
      expect(settled).toBe(false);
      expect(getRegistry().tasks.size).toBe(0);

      if (outcome === "exit")
        NodeFS.appendFileSync(logPath, markerNeedle(nonce).toString() + "0\n");
      await vi.advanceTimersByTimeAsync(1);
      if (outcome === "manual move" || outcome.startsWith("steer")) {
        await vi.advanceTimersByTimeAsync(60_000);
        expect(settled).toBe(false);
        expect(getRegistry().tasks.size).toBe(0);
        expect(
          [...getRegistry().foreground][0]?.promote(
            outcome.startsWith("steer") ? "steer" : "action",
          ),
        ).toBe(true);
        const [task] = [...getRegistry().tasks.values()];
        if (task === undefined) throw new Error("Expected a background task");
        expect(task).toMatchObject({
          pid: 123,
          state: "running",
          logPath,
          toolCallId: "build",
        });
        expect(task.deadline).toBe(task.startedAt + timeout * 1000);
        expect(task.awaited === true).toBe(outcome === "steer");
        controller.abort();
        expect(port.launch).toHaveBeenCalledTimes(1);
        expect(port.signalGroup).not.toHaveBeenCalled();
        expect(await result).toMatchObject({
          value: {
            content: [
              {
                type: "text",
                text:
                  outcome === "steer"
                    ? expect.stringContaining("It is marked as waited on")
                    : outcome === "steer before readiness"
                      ? expect.stringContaining("It is not marked as waited on")
                      : expect.stringMatching(
                          new RegExp(`^The user moved this command.*taskIds: \\["${task.id}"\\]`),
                        ),
              },
            ],
            structuredContent: {
              t3_background: true,
              task_id: task.id,
              output: "Build started\n",
            },
          },
        });
        NodeFS.appendFileSync(logPath, "Build continued\n");
        expect(readOutput(task, {}).data.output).toBe("Build continued");
      } else if (outcome === "timeout") {
        expect(await result).toMatchObject({
          error: { message: expect.stringContaining("Command timed out after 600 seconds") },
        });
        expect(port.signalGroup).toHaveBeenCalledWith(123, "SIGKILL");
        expect(getRegistry().tasks.size).toBe(0);
      } else {
        await vi.advanceTimersByTimeAsync(100);
        expect(getRegistry().tasks.size).toBe(0);
        expect(await result).toMatchObject({ value: { structuredContent: { exit_code: 0 } } });
      }
    } finally {
      controller.abort();
      await endSession();
      vi.useRealTimers();
      vi.unstubAllEnvs();
      NodeFS.rmSync(root, { force: true, recursive: true });
    }
  },
);
