// @effect-diagnostics nodeBuiltinImport:off globalDate:off globalTimers:off - this source executes inside Pi, without Effect.
// The shell wrapper and its spawn. A task is `sh` running the command, spawned
// detached so it leads its own process group, with stdout and stderr on the
// log's file descriptor. The command travels as an argument, never inside the
// wrapper text, so quotes, `#`, `$` and heredocs reach `sh` as written. When
// the command exits the wrapper appends the marker line that ends the log. A
// separate watcher, its own detached process outside the task's group, kills
// whatever the command left running when Pi dies (see `WATCH`).
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as pi from "@earendil-works/pi-coding-agent";

import { debugError } from "./debug.ts";

// The subshell keeps its own job notices out of the log. Only command stderr
// uses fd 3, and the command cannot inherit that descriptor.
const WRAPPER = [
  "cmd=$1; nonce=$2; shift 3; exec 3>&2 2>/dev/null",
  '( "$@" "$cmd" 2>&3 3>&- ); code=$?',
  'printf "\\n__PI_BG_EXIT__:%s:%s\\n" "$nonce" "$code"',
].join("\n");

// The detached watcher runs outside the task group. It sends SIGKILL only
// if Pi is gone and the task group still exists.
const WATCH =
  'pi=$1; grp=$2; nonce=$3; exec 2>/dev/null; while kill -0 "$pi"; do kill -s 0 -- "-$grp" || exit 0; sleep 1; done; kill -s 0 -- "-$grp" || exit 0; printf "\\n__PI_BG_GONE__:%s\\n" "$nonce"; kill -s KILL -- "-$grp"';

/** `$XDG_STATE_HOME/t3-pi-bash`, by default `~/.local/state/t3-pi-bash`. */
export function stateRoot(): string {
  return (
    process.env.T3_PI_BASH_LOG_ROOT ||
    NodePath.join(
      process.env.XDG_STATE_HOME || NodePath.join(NodeOS.homedir(), ".local", "state"),
      "t3-pi-bash",
    )
  );
}

/** The file in a session log directory naming the Pi process that created it. */
export const OWNER_FILE = "owner.pid";

/** This session's log directory, created `0o700` and tagged with this process's pid so another Pi can tell it is live. */
export function sessionLogDir(sessionId: string): string {
  const dir = NodePath.join(stateRoot(), sessionId);
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  NodeFS.chmodSync(dir, 0o700);
  // Written aside and renamed in, so another Pi's cleanup never reads a truncated, empty marker.
  const tmp = NodePath.join(dir, `${OWNER_FILE}.${process.pid}.tmp`);
  try {
    NodeFS.writeFileSync(tmp, String(process.pid), { mode: 0o600 });
    NodeFS.renameSync(tmp, NodePath.join(dir, OWNER_FILE));
  } catch (error) {
    debugError("owner-marker", error, { dir });
    try {
      NodeFS.rmSync(tmp, { force: true });
    } catch (rmError) {
      debugError("owner-marker-rm", rmError, { dir });
      // nothing more to do
    }
    // the directory stays usable without an owner marker
  }
  return dir;
}

/** The pid in a session directory's owner marker, or `undefined` when it has none or is malformed. */
export function ownerPid(dir: string): number | undefined {
  try {
    const pid = Number(NodeFS.readFileSync(NodePath.join(dir, OWNER_FILE), "utf8").trim());
    // Bounded like `process.kill`: a larger value throws rather than answering liveness.
    return Number.isInteger(pid) && pid > 1 && pid <= 0x7fffffff ? pid : undefined;
  } catch (error) {
    // A directory without a marker is the ordinary case, not worth a line.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") debugError("owner-pid", error, { dir });
    return undefined;
  }
}

export type Shell = { shell: string; args: string[]; env: NodeJS.ProcessEnv };

/**
 * The shell and environment Pi's own `bash` tool uses: `getShellConfig`, and
 * `getShellEnv` (Pi's bin dir at the front of PATH). An export a Pi version
 * lacks falls back: `getShellEnv` to `process.env` with `<agent dir>/bin`
 * prepended, `getShellConfig` (or a throw from it) to `sh -c`.
 */
export function resolveShell(): Shell {
  const api = pi as unknown as Record<string, ((...args: never[]) => unknown) | undefined>;
  let shell = "sh";
  let args = ["-c"];
  try {
    const config = api.getShellConfig?.() as { shell: string; args: string[] } | undefined;
    if (config !== undefined) ({ shell, args } = config);
  } catch (error) {
    debugError("shell-config", error);
    // keep sh -c
  }
  let env: NodeJS.ProcessEnv | undefined;
  try {
    env = api.getShellEnv?.() as NodeJS.ProcessEnv | undefined;
  } catch (error) {
    debugError("shell-env", error);
    // use the fallback
  }
  if (env === undefined) {
    env = { ...process.env };
    try {
      const bin = NodePath.join(api.getAgentDir?.() as string, "bin");
      const key = Object.keys(env).find((k) => k.toLowerCase() === "path") ?? "PATH";
      const current = env[key] ?? "";
      // As Pi's `getShellEnv`: the PATH is kept as written, empty entries included.
      if (!current.split(NodePath.delimiter).includes(bin))
        env[key] = [bin, current].filter(Boolean).join(NodePath.delimiter);
    } catch (error) {
      debugError("agent-dir", error);
      // no agent dir: leave PATH alone
    }
  }
  return { shell, args, env };
}

export type LaunchOptions = {
  command: string;
  cwd: string;
  logPath: string;
  /** Random per task; the wrapper writes it into the marker. */
  nonce: string;
  /** Overrides `resolveShell()`, for a caller that already has Pi's environment. */
  shell?: Shell | undefined;
  /** The pid the watcher watches: when it is gone the watcher kills the task's group. Default: this process. */
  piPid?: number;
  /** Pi's per-session variables for the command; the same names inherited from `env` are dropped first. */
  sessionEnv?: Record<string, string>;
};

/** The variables Pi's `bash` tool sets from the session, and clears when it has none. */
export const SESSION_ENV_KEYS = [
  "PI_SESSION_ID",
  "PI_SESSION_FILE",
  "PI_PROVIDER",
  "PI_MODEL",
  "PI_REASONING_LEVEL",
];

/**
 * Start `command` detached in Pi's shell, writing its output and the marker
 * to the new file `logPath` (which must not exist). Resolves to the wrapper's pid once the process exists; rejects,
 * leaving no log behind, when the working directory is missing or the spawn fails.
 */
export async function launch(options: LaunchOptions): Promise<number> {
  const { command, cwd, logPath, nonce } = options;
  try {
    NodeFS.accessSync(cwd, NodeFS.constants.F_OK);
  } catch (error) {
    debugError("launch-cwd", error, { cwd });
    throw new Error(`Working directory does not exist: ${cwd}\nCannot execute bash commands.`, {
      cause: error,
    });
  }
  const { shell, args, env: base } = options.shell ?? resolveShell();
  const env = { ...base };
  for (const key of SESSION_ENV_KEYS) delete env[key];
  delete env.T3_PI_BASH_TOKEN;
  delete env.T3_PI_BASH_ENDPOINT;
  Object.assign(env, options.sessionEnv);
  // Exclusive: a log that already exists belongs to an earlier run and must not be appended to.
  const fd = NodeFS.openSync(logPath, "wx", 0o600);
  try {
    const child = NodeChildProcess.spawn(
      "sh",
      [
        "-c",
        WRAPPER,
        "t3-pi-bash",
        command,
        nonce,
        String(options.piPid ?? process.pid),
        shell,
        ...args,
      ],
      {
        cwd,
        env,
        detached: true,
        stdio: ["ignore", fd, fd],
      },
    );
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.on("error", (error) => debugError("child-error", error, { pid: child.pid })); // a later error must not become an uncaught exception
    child.unref();
    if (child.pid === undefined)
      throw new Error(`could not start the shell for ${JSON.stringify(command)}`);
    // The watcher outlives the command while its group has members, and kills them
    // when Pi dies. It fails open: a watcher that cannot start leaves the task
    // running without a crash watch, never failing the task itself.
    try {
      const watcher = NodeChildProcess.spawn(
        "sh",
        [
          "-c",
          WATCH,
          "pi-bg-watch",
          String(options.piPid ?? process.pid),
          String(child.pid),
          nonce,
        ],
        { detached: true, stdio: ["ignore", fd, fd] },
      );
      watcher.on("error", (error) => debugError("watcher-error", error, { pid: child.pid })); // the async "error" event is the same fail-open path
      watcher.unref();
    } catch (error) {
      debugError("watcher-spawn", error, { pid: child.pid });
      // Spawn threw synchronously: the task still runs, unprotected.
    }
    return child.pid;
  } catch (error) {
    NodeFS.rmSync(logPath, { force: true });
    throw error;
  } finally {
    NodeFS.closeSync(fd);
  }
}
