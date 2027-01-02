export const PI_BASH_HANDOFF_WIDGET = "t3:pi-bash-handoff:v1";
export const PI_BASH_ENDPOINT = "T3_PI_BASH_ENDPOINT";
export const PI_BASH_TOKEN = "T3_PI_BASH_TOKEN";
export const PI_BASH_LOG_ROOT = "T3_PI_BASH_LOG_ROOT";
export const PI_BASH_MAX_FRAME = 256 * 1024;
export const PI_BASH_STOP_GRACE_MS = 3000;
export const PI_BASH_AFTER_KILL_MS = 1000;

export type PiBashTask = {
  readonly toolCallId: string;
  readonly id: string;
  readonly state: "running" | "exited" | "exit-unknown" | "killed" | "session-ended";
  readonly startedAt: number;
  readonly endedAt?: number;
  readonly exitCode?: number | undefined;
  readonly reason?: string | undefined;
  readonly awaited: boolean;
  readonly needsUserAction?: boolean;
  readonly keepAlive: boolean;
  readonly wakePending?: boolean;
  readonly groupActive: boolean;
  readonly tail?: string;
  readonly archive?: {
    readonly nonce: string;
    readonly length: number;
    readonly removed: ReadonlyArray<{ readonly start: number; readonly end: number }>;
    readonly open?: true;
  };
};

export type PiBashCommand =
  | { readonly type: "stop"; readonly id: string; readonly report?: true }
  | { readonly type: "promote"; readonly toolCallId: string; readonly forSteer?: true }
  | {
      readonly type: "await";
      readonly id: string;
      readonly awaited: boolean;
      readonly needsUserAction?: boolean;
    }
  | { readonly type: "read"; readonly id: string; readonly before?: number };
export type PiBashRequest = PiBashCommand & {
  readonly requestId: string;
  readonly sessionId: string;
};
export type PiBashLogPage = {
  readonly text: string;
  /** Byte offset in the uncompressed file, including regions hidden from the user. */
  readonly before: number | null;
};
export type PiBashResponse =
  | {
      readonly type: "response";
      readonly requestId: string;
      readonly ok: true;
      readonly page?: PiBashLogPage;
    }
  | {
      readonly type: "response";
      readonly requestId: string;
      readonly ok: false;
      readonly error: string;
    };
export type PiBashEvent =
  | { readonly type: "hello"; readonly token: string; readonly sessionId: string }
  | { readonly type: "foreground"; readonly toolCallId: string }
  | { readonly type: "task"; readonly task: PiBashTask }
  | { readonly type: "output"; readonly toolCallId: string; readonly text: string }
  | PiBashResponse;

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const id = (value: unknown) =>
  typeof value === "string" && value.length > 0 && value.length <= 2048;
const integer = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value);

export function decodePiBashEvent(value: unknown): PiBashEvent | undefined {
  const data = record(value);
  if (data === undefined) return;
  switch (data.type) {
    case "hello":
      if (id(data.token) && id(data.sessionId)) return data as PiBashEvent;
      return;
    case "foreground":
      if (id(data.toolCallId)) return data as PiBashEvent;
      return;
    case "output":
      if (id(data.toolCallId) && typeof data.text === "string") return data as PiBashEvent;
      return;
    case "task": {
      const task = record(data.task);
      const archive = record(task?.archive);
      if (
        task?.archive !== undefined &&
        (!archive ||
          typeof archive.nonce !== "string" ||
          !/^[a-f0-9]{32}$/.test(archive.nonce) ||
          !integer(archive.length) ||
          (archive.open !== undefined && archive.open !== true) ||
          !Array.isArray(archive.removed) ||
          archive.removed.length > 2 ||
          !archive.removed.every((value: unknown) => {
            const region = record(value);
            return region && integer(region.start) && integer(region.end);
          }))
      )
        return;
      if (
        task &&
        id(task.id) &&
        id(task.toolCallId) &&
        ["running", "exited", "exit-unknown", "killed", "session-ended"].includes(
          String(task.state),
        ) &&
        integer(task.startedAt) &&
        (task.endedAt === undefined || integer(task.endedAt)) &&
        (task.exitCode === undefined || integer(task.exitCode)) &&
        (task.reason === undefined || typeof task.reason === "string") &&
        (task.tail === undefined || typeof task.tail === "string") &&
        typeof task.awaited === "boolean" &&
        (task.needsUserAction === undefined || typeof task.needsUserAction === "boolean") &&
        (task.wakePending === undefined || typeof task.wakePending === "boolean") &&
        typeof task.keepAlive === "boolean" &&
        typeof task.groupActive === "boolean"
      )
        return data as PiBashEvent;
      return;
    }
    case "response": {
      if (!id(data.requestId)) return;
      if (data.ok === false && typeof data.error === "string") return data as PiBashResponse;
      if (data.ok !== true) return;
      if (data.page === undefined) return data as PiBashResponse;
      const page = record(data.page);
      if (page && typeof page.text === "string" && (page.before === null || integer(page.before)))
        return data as PiBashResponse;
    }
  }
}

export function decodePiBashRequest(value: unknown): PiBashRequest | undefined {
  const data = record(value);
  if (data === undefined || !id(data.sessionId) || !id(data.requestId)) return;
  if (
    data.type === "promote" &&
    id(data.toolCallId) &&
    (data.forSteer === undefined || data.forSteer === true)
  )
    return data as PiBashRequest;
  if (!id(data.id)) return;
  if (data.type === "stop" && (data.report === undefined || data.report === true))
    return data as PiBashRequest;
  if (
    data.type === "await" &&
    typeof data.awaited === "boolean" &&
    (data.needsUserAction === undefined || typeof data.needsUserAction === "boolean")
  )
    return data as PiBashRequest;
  if (
    data.type === "read" &&
    (data.before === undefined || (integer(data.before) && Number(data.before) > 0))
  )
    return data as PiBashRequest;
}
