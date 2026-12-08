// oxlint-disable effecttsgo/node-builtin-import -- Pure synchronous hashing keeps page matching bounded without a runtime dependency.
import * as NodeCrypto from "node:crypto";
import type { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderApprovalPushHooks } from "@t3tools/contracts/providerPolicy";
import type { McpStartupFailure } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { applyThreadToolOverrides, isAgentMcpServerOff } from "@t3tools/shared/agentTools";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { stableStringify } from "@t3tools/shared/relaySigning";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";

import * as Option from "effect/Option";
import type * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import type { McpProviderSessionConfig } from "./mcpSession.ts";
import { randomUuidV4 } from "./randomUuid.ts";

// Other providers may never consume these references.
const MAX_KEPT_HTML_RENDERS = 64;
const MAX_KEPT_TOOL_RESULTS = 64;
// Screenshots make kept results large; a thread keeps at most this much until its turn ends.
const MAX_KEPT_TOOL_RESULT_BYTES = 32 * 1024 * 1024;
// A request whose call never comes back for its answer stays until the session ends.
const MAX_KEPT_APPROVAL_REQUESTS = 8;

// Antigravity truncates long HTML arguments to a marked tail of at most 8,000 characters.
const BOUNDED_TEXT_MARKER = "[Earlier output truncated]\n\n";
const KEPT_HTML_END_LENGTH = 8_000;

interface KeptHtmlRender {
  readonly path: string | undefined;
  readonly title: string;
  readonly height: number;
  readonly htmlLength: number;
  readonly htmlHash: string;
  readonly htmlEnd: string;
  readonly reference: HtmlRenderReference;
}

interface KeptToolResult {
  readonly toolName: string;
  readonly inputHash: string;
  readonly outputJson: string;
  readonly output: Record<string, unknown>;
}

/** What one of T3's own MCP tools is asking the person behind a thread to approve. */
export interface T3ApprovalRequest {
  /** The whole question, as the provider's client hands it on. */
  readonly message: string;
  readonly pushHooks?: ProviderApprovalPushHooks | undefined;
  /** What an answer is given for; an answer to another state does not count for this request. */
  readonly state?: string | undefined;
}

/** A request T3 is waiting on, and what the person answered once an adapter has shown it. */
export interface KeptApprovalRequest extends T3ApprovalRequest {
  readonly id: string;
  readonly approved?: boolean | undefined;
}

interface ToolResultState {
  readonly entries: ReadonlyMap<string, ReadonlyArray<KeptToolResult>>;
  readonly epochs: ReadonlyMap<string, number>;
}

interface ArtifactScope {
  readonly runtimeSessionId?: ProviderSessionId | undefined;
  readonly providerSessionId?: string | undefined;
}

const hashText = (text: string) => NodeCrypto.createHash("sha256").update(text).digest("hex");

export const hashToolInput = (input: unknown): string => {
  const normalized = Predicate.isObject(input) && !Array.isArray(input) ? input : {};
  return hashText(stableStringify(normalized));
};

type StartupFailure = McpStartupFailure & { readonly instanceId: ProviderInstanceId };
type StartupStatus = Pick<McpStartupFailure, "canDisable" | "signIn">;
type StartupFailureScope = Omit<StartupFailure, keyof StartupStatus>;

/** Whether a new process for this thread would still load the server `definedBy` names. */
const stillLoads = (
  settings: ServerSettings,
  project: McpProviderSessionConfig["mcpProject"],
  name: string,
  definedBy: StartupFailure["definedBy"],
): boolean => {
  if (definedBy === "agent") return !isAgentMcpServerOff(settings, name);
  const projectId = project?.id ?? null;
  const projectOwns =
    projectId !== null &&
    settings.projectSettingsOverrides[projectId]?.mcpServers?.[name]?.transport !== undefined;
  if (projectOwns !== (definedBy === "project")) return false;
  const { mcpServers } = applyThreadToolOverrides(
    resolveProjectSettings(settings, projectId).settings,
    project?.toolOverrides,
  );
  return mcpServers[name]?.enabled === true;
};

interface WaitingThreads {
  readonly threads: Map<ThreadId, StartupStatus>;
  /** Whose report the row shows. */
  shownBy?: ThreadId;
}

const sameStatus = (left: StartupStatus | undefined, right: StartupStatus) =>
  left !== undefined &&
  left.canDisable === right.canDisable &&
  left.signIn?.threadId === right.signIn?.threadId &&
  left.signIn?.providerThreadId === right.signIn?.providerThreadId;

export class McpProviderSessions extends Context.Service<
  McpProviderSessions,
  {
    readonly startupFailures: Effect.Effect<ReadonlyArray<StartupFailure>>;
    readonly startupFailureChanges: Stream.Stream<ReadonlyArray<StartupFailure>>;
    /**
     * A running process keeps listing servers removed or turned off since it started. With the
     * current `settings`, a failure of one is dropped, since nothing would clear it later.
     */
    readonly reportStartup: (
      threadId: ThreadId,
      instanceId: ProviderInstanceId,
      name: string,
      failure: StartupStatus | null,
      settings?: ServerSettings,
    ) => Effect.Effect<void>;
    readonly clearStartupFailures: (
      matches: (failure: StartupFailure) => boolean,
    ) => Effect.Effect<void>;
    readonly set: (config: McpProviderSessionConfig) => Effect.Effect<void>;
    readonly read: (
      threadId: ThreadId,
      runtimeSessionId?: ProviderSessionId,
    ) => Effect.Effect<McpProviderSessionConfig | undefined>;
    readonly clear: (
      threadId: ThreadId,
      credential?: { readonly runtimeSessionId: ProviderSessionId; readonly id: string },
    ) => Effect.Effect<void>;
    readonly recordHtmlRender: (
      threadId: ThreadId,
      input: {
        readonly html: string;
        readonly path?: string | undefined;
        readonly title: string;
        readonly height: number;
      },
      reference: HtmlRenderReference,
      scope?: ArtifactScope,
    ) => Effect.Effect<void>;
    // A reported attachment consumes that exact page; otherwise the oldest page for a path, or a
    // unique inline match.
    readonly takeHtmlRender: (
      threadId: ThreadId,
      input: PageInput,
      reported?: HtmlRenderReference,
      scope?: ArtifactScope,
    ) => Effect.Effect<HtmlRenderReference | undefined>;
    readonly toolResultEpoch: (threadId: ThreadId, scope?: ArtifactScope) => Effect.Effect<number>;
    readonly recordToolResult: (
      threadId: ThreadId,
      toolName: string,
      input: unknown,
      output: Record<string, unknown>,
      options?: ArtifactScope & { readonly epoch?: number | undefined },
    ) => Effect.Effect<void>;
    // A reported output consumes only an exact (tool, input, output) match; input-only recovery
    // consumes a match only when all matching candidates carry the same output.
    readonly takeToolResult: (
      threadId: ThreadId,
      toolName: string,
      input: unknown,
      reported?: Record<string, unknown>,
      scope?: ArtifactScope,
    ) => Effect.Effect<Record<string, unknown> | undefined>;
    readonly clearToolResults: (threadId: ThreadId, scope?: ArtifactScope) => Effect.Effect<void>;
    // The provider's client hands an adapter a server name and the message. This is how the
    // adapter learns a request is T3's own, and what it names, from T3 itself: kept from when
    // T3 asks until it has the answer. Recording returns the request's own id, and only that id
    // forgets it: two calls may ask the same thing at once, and one may outlive its session.
    readonly recordApprovalRequest: (
      threadId: ThreadId,
      request: T3ApprovalRequest,
      scope?: ArtifactScope,
    ) => Effect.Effect<string>;
    readonly findApprovalRequest: (
      threadId: ThreadId,
      message: string,
      scope?: ArtifactScope,
    ) => Effect.Effect<KeptApprovalRequest | undefined>;
    readonly forgetApprovalRequest: (
      threadId: ThreadId,
      id: string,
      scope?: ArtifactScope,
    ) => Effect.Effect<void>;
    // An adapter that shows T3's own requests says so for its provider instance and passes on
    // each answer the person gave in the app. It is handed the message and no id, so the answer
    // counts for every request of the thread asking `message` that has none yet. For those
    // instances that answer, not the client's reply, is what T3 goes by.
    readonly showsApprovalRequests: (providerInstanceId: ProviderInstanceId) => Effect.Effect<void>;
    // An adapter that recovers T3 tool results says so for its provider instance, so screenshot
    // results are kept only where something will take them back out.
    readonly recoversToolResultImages: (
      providerInstanceId: ProviderInstanceId,
    ) => Effect.Effect<void>;
    readonly areToolResultImagesRecovered: (
      providerInstanceId: ProviderInstanceId,
    ) => Effect.Effect<boolean>;
    readonly areApprovalRequestsShown: (
      providerInstanceId: ProviderInstanceId,
    ) => Effect.Effect<boolean>;
    readonly answerApprovalRequests: (
      threadId: ThreadId,
      message: string,
      approved: boolean,
      scope?: ArtifactScope,
    ) => Effect.Effect<void>;
    // Ends the request and returns it as it was, with the person's answer if one was given.
    readonly takeApprovalRequest: (
      threadId: ThreadId,
      id: string,
      scope?: ArtifactScope,
    ) => Effect.Effect<KeptApprovalRequest | undefined>;
  }
>()("@t3tools/provider-core/server/McpProviderSessions") {}

interface PageInput {
  readonly html?: unknown;
  readonly path?: unknown;
  readonly title?: unknown;
  readonly height?: unknown;
}

const matchingPageIndex = (kept: ReadonlyArray<KeptHtmlRender>, input: PageInput): number => {
  const height =
    typeof input.height === "string" && input.height.trim() !== ""
      ? Number(input.height)
      : input.height;
  const sameFrame = (page: KeptHtmlRender) => page.title === input.title && page.height === height;
  const path = input.path;
  // The handler refuses a call with both sources, so it published nothing to recover. Its decoder
  // reads null as an omitted source.
  if (path !== undefined && path !== null && input.html !== undefined && input.html !== null) {
    return -1;
  }
  if (typeof path === "string" && path.length > 0) {
    // An edited file is published again under the same path; completions arrive in publish order.
    return kept.findIndex((page) => page.path === path && sameFrame(page));
  }
  const html = input.html;
  if (typeof html !== "string" || html.length === 0) {
    return -1;
  }
  const htmlHash = hashText(html);
  const tail = html.startsWith(BOUNDED_TEXT_MARKER)
    ? html.slice(BOUNDED_TEXT_MARKER.length)
    : undefined;
  const matches = kept.flatMap((page, index) =>
    page.path === undefined &&
    sameFrame(page) &&
    (page.htmlHash === htmlHash ||
      (tail !== undefined &&
        tail.length > 0 &&
        tail.length < page.htmlLength &&
        page.htmlEnd.endsWith(tail)))
      ? [index]
      : [],
  );
  // Identical pages are interchangeable, so repeats are taken in publish order.
  if (matches.length > 1 && matches.every((index) => kept[index]!.htmlHash === htmlHash)) {
    return matches[0]!;
  }
  return matches.length === 1 ? matches[0]! : -1;
};

const matchingToolResultIndex = (
  kept: ReadonlyArray<KeptToolResult>,
  toolName: string,
  input: unknown,
  reported?: Record<string, unknown>,
): number => {
  const inputHash = hashToolInput(input);
  if (reported !== undefined) {
    const reportedJson = stableStringify(reported);
    return kept.findIndex(
      (entry) =>
        entry.toolName === toolName &&
        entry.inputHash === inputHash &&
        entry.outputJson === reportedJson,
    );
  }
  const matches = kept.flatMap((entry, index) =>
    entry.toolName === toolName && entry.inputHash === inputHash ? [index] : [],
  );
  if (matches.length === 0) return -1;
  if (matches.length === 1) return matches[0]!;
  // Identical outputs (e.g. repeated send_to_user calls) are interchangeable; differing outputs
  // (e.g. parallel identical-input delegate_task calls) stay unclaimed to avoid misattribution.
  const firstOutput = kept[matches[0]!]!.outputJson;
  return matches.every((index) => kept[index]!.outputJson === firstOutput) ? matches[0]! : -1;
};

/**
 * Drops the oldest results until the thread fits the count and byte limits. Every result kept for
 * the same call input goes with it, so an input-only lookup can never hand the dropped call's
 * sibling output to another call.
 */
const withinLimits = (kept: ReadonlyArray<KeptToolResult>): ReadonlyArray<KeptToolResult> => {
  let rest = kept;
  let bytes = rest.reduce((total, entry) => total + entry.outputJson.length, 0);
  while (rest.length > MAX_KEPT_TOOL_RESULTS || bytes > MAX_KEPT_TOOL_RESULT_BYTES) {
    const oldest = rest[0]!;
    const dropped = rest.filter(
      (entry) => entry.toolName === oldest.toolName && entry.inputHash === oldest.inputHash,
    );
    rest = rest.filter((entry) => !dropped.includes(entry));
    bytes -= dropped.reduce((total, entry) => total + entry.outputJson.length, 0);
  }
  return rest;
};

const clearThreadToolResults = (state: ToolResultState, key: string): ToolResultState => {
  const entries = new Map(state.entries);
  entries.delete(key);
  const epochs = new Map(state.epochs);
  epochs.set(key, (state.epochs.get(key) ?? 0) + 1);
  return { entries, epochs };
};

const sessionKey = (threadId: ThreadId, runtimeSessionId?: string) =>
  JSON.stringify([threadId, runtimeSessionId]);

const holdsSession = (
  sessions: ReadonlyMap<string, McpProviderSessionConfig>,
  threadId: ThreadId,
  instanceId: ProviderInstanceId,
) =>
  sessions
    .values()
    .some((config) => config.threadId === threadId && config.providerInstanceId === instanceId);

const make = Effect.gen(function* () {
  const failures = yield* SubscriptionRef.make<ReadonlyArray<StartupFailure>>([]);
  const sessions = yield* Ref.make(new Map<string, McpProviderSessionConfig>());
  // Settings shows one row per server; each thread still waiting on it keeps its own report here,
  // so one thread recovering or signing in leaves the row to the others.
  const waitingThreads = new WeakMap<StartupFailure, WaitingThreads>();
  /**
   * The row for the threads still waiting: `row` itself when what it shows still holds, none when
   * nobody waits. A thread with no session on the instance starts a new process and reports again,
   * so only `reporter`, whose report this is, may wait without one.
   */
  const shownFailure = (
    row: StartupFailureScope | StartupFailure,
    waiting: WaitingThreads,
    live: ReadonlyMap<string, McpProviderSessionConfig>,
    reporter?: ThreadId,
  ): StartupFailure | undefined => {
    // The row offers the latest sign-in, since a thread's plain failure can't use another's.
    let shown: StartupStatus | undefined;
    for (const [threadId, status] of waiting.threads) {
      if (threadId !== reporter && !holdsSession(live, threadId, row.instanceId)) {
        waiting.threads.delete(threadId);
      } else if (status.signIn !== undefined || shown?.signIn === undefined) {
        shown = status;
        waiting.shownBy = threadId;
      }
    }
    if (shown === undefined) return undefined;
    if ("canDisable" in row && sameStatus(row, shown)) return row;
    const { instanceId, name, definedBy, projectId } = row;
    const next: StartupFailure = { instanceId, name, definedBy, projectId, ...shown };
    waitingThreads.set(next, waiting);
    return next;
  };
  const htmlRenders = yield* Ref.make(new Map<string, ReadonlyArray<KeptHtmlRender>>());
  const toolResultState = yield* Ref.make<ToolResultState>({
    entries: new Map(),
    epochs: new Map(),
  });
  const approvalRequests = yield* Ref.make(new Map<string, ReadonlyArray<KeptApprovalRequest>>());
  const approvalRequestsShownBy = yield* Ref.make<ReadonlySet<ProviderInstanceId>>(new Set());
  const toolResultImagesRecoveredBy = yield* Ref.make<ReadonlySet<ProviderInstanceId>>(new Set());
  const without = <A>(kept: ReadonlyMap<string, A>, key: string) => {
    const next = new Map(kept);
    next.delete(key);
    return next;
  };
  const artifactKey = Effect.fnUntraced(function* (threadId: ThreadId, scope?: ArtifactScope) {
    if (scope?.runtimeSessionId === undefined) return sessionKey(threadId);
    const current = (yield* Ref.get(sessions)).get(sessionKey(threadId, scope.runtimeSessionId));
    if (
      scope.providerSessionId !== undefined &&
      current?.providerSessionId !== scope.providerSessionId
    ) {
      return undefined;
    }
    return sessionKey(threadId, current?.providerSessionId);
  });
  const takeApprovalRequest = Effect.fnUntraced(function* (
    threadId: ThreadId,
    id: string,
    scope?: ArtifactScope,
  ) {
    const key = yield* artifactKey(threadId, scope);
    if (key === undefined) return undefined;
    return yield* Ref.modify(approvalRequests, (current) => {
      const kept = current.get(key);
      const taken = kept?.find((candidate) => candidate.id === id);
      if (kept === undefined || taken === undefined) return [undefined, current];
      const rest = kept.filter((candidate) => candidate.id !== id);
      return [taken, rest.length === 0 ? without(current, key) : new Map(current).set(key, rest)];
    });
  });
  const clearArtifacts = (key: string, removed = false) =>
    Ref.update(htmlRenders, (current) => without(current, key)).pipe(
      Effect.andThen(
        Ref.update(toolResultState, (state) =>
          removed
            ? { entries: without(state.entries, key), epochs: without(state.epochs, key) }
            : clearThreadToolResults(state, key),
        ),
      ),
      Effect.andThen(Ref.update(approvalRequests, (kept) => without(kept, key))),
    );
  return McpProviderSessions.of({
    startupFailures: SubscriptionRef.get(failures),
    startupFailureChanges: SubscriptionRef.changes(failures),
    reportStartup: Effect.fn("McpProviderSessions.reportStartup")(
      function* (threadId, instanceId, name, status, settings) {
        if (status === null && (yield* SubscriptionRef.get(failures)).length === 0) return;
        const live = yield* Ref.get(sessions);
        const session = [...live.values()].findLast(
          (config) => config.threadId === threadId && config.providerInstanceId === instanceId,
        );
        if (session?.subagent) return;
        const supplied = session?.tools?.servers.some((server) => server.name === name);
        const definedBy = !supplied
          ? "agent"
          : session?.mcpProject?.servers.has(name)
            ? "project"
            : "settings";
        if (
          status !== null &&
          settings &&
          !stillLoads(settings, session?.mcpProject, name, definedBy)
        )
          return;
        const projectId = definedBy === "settings" ? null : (session?.mcpProject?.id ?? null);
        yield* SubscriptionRef.updateSome(failures, (current) => {
          const index = current.findIndex(
            (entry) =>
              entry.instanceId === instanceId &&
              entry.name === name &&
              entry.definedBy === definedBy &&
              entry.projectId === projectId,
          );
          const row = current[index];
          if (row === undefined && status === null) return Option.none();
          const waiting: WaitingThreads = (row && waitingThreads.get(row)) ?? {
            threads: new Map(),
          };
          // Another thread's report says nothing about a process that is still running without
          // the server, so the row changes hands only when the thread it shows has gone.
          const shownStays =
            waiting.shownBy !== threadId &&
            waiting.shownBy !== undefined &&
            holdsSession(live, waiting.shownBy, instanceId);
          if (status === null) {
            waiting.threads.delete(threadId);
            if (shownStays) return Option.none();
          } else if (sameStatus(waiting.threads.get(threadId), status)) {
            if (shownStays || waiting.shownBy === threadId) return Option.none();
          } else {
            waiting.threads.delete(threadId);
            waiting.threads.set(threadId, status);
          }
          const next = shownFailure(
            row ?? { instanceId, name, definedBy, projectId },
            waiting,
            live,
            threadId,
          );
          if (next === row) return Option.none();
          if (next === undefined) return Option.some(current.toSpliced(index, 1));
          return Option.some(row === undefined ? [...current, next] : current.with(index, next));
        });
      },
    ),
    clearStartupFailures: Effect.fn("McpProviderSessions.clearStartupFailures")(
      function* (matches) {
        const live = yield* Ref.get(sessions);
        yield* SubscriptionRef.updateSome(failures, (current) => {
          const next = current.flatMap((row) => {
            const waiting = waitingThreads.get(row);
            if (waiting === undefined) return matches(row) ? [] : [row];
            let matched = false;
            for (const [waitingThreadId, status] of waiting.threads) {
              const { instanceId, name, definedBy, projectId } = row;
              if (matches({ instanceId, name, definedBy, projectId, ...status })) {
                waiting.threads.delete(waitingThreadId);
                matched = true;
              }
            }
            return matched ? (shownFailure(row, waiting, live) ?? []) : [row];
          });
          return next.length === current.length &&
            next.every((row, index) => row === current[index])
            ? Option.none()
            : Option.some(next);
        });
      },
    ),
    set: Effect.fn("McpProviderSessions.set")(function* (config) {
      const key = sessionKey(config.threadId, config.runtimeSessionId);
      const previous = yield* Ref.modify(
        sessions,
        (current) => [current.get(key), new Map(current).set(key, config)] as const,
      );
      if (previous?.providerSessionId !== config.providerSessionId) {
        if (config.runtimeSessionId === undefined) {
          yield* clearArtifacts(sessionKey(config.threadId));
        } else if (previous !== undefined) {
          yield* clearArtifacts(sessionKey(config.threadId, previous.providerSessionId), true);
        }
      }
    }),
    read: Effect.fn("McpProviderSessions.read")(function (threadId, runtimeSessionId) {
      return Ref.get(sessions).pipe(
        Effect.map(
          (current) =>
            current.get(sessionKey(threadId, runtimeSessionId)) ??
            current.get(sessionKey(threadId)),
        ),
      );
    }),
    clear: Effect.fn("McpProviderSessions.clear")(function* (threadId, credential) {
      const removed = yield* Ref.modify(
        sessions,
        (
          current,
        ): readonly [
          ReadonlyArray<McpProviderSessionConfig>,
          Map<string, McpProviderSessionConfig>,
        ] => {
          if (credential === undefined) {
            const entries = [...current];
            const matching = entries.filter(([, config]) => config.threadId === threadId);
            return [
              matching.map(([, config]) => config),
              new Map(entries.filter(([, config]) => config.threadId !== threadId)),
            ] as const;
          }
          const key = sessionKey(threadId, credential.runtimeSessionId);
          const config = current.get(key);
          if (config?.providerSessionId !== credential.id) return [[], current] as const;
          return [[config], without(current, key)] as const;
        },
      );
      yield* Effect.forEach(
        removed,
        (config) =>
          config.runtimeSessionId === undefined
            ? Effect.void
            : clearArtifacts(sessionKey(threadId, config.providerSessionId), true),
        { discard: true },
      );
      if (credential === undefined) yield* clearArtifacts(sessionKey(threadId));
    }),
    recordHtmlRender: Effect.fn("McpProviderSessions.recordHtmlRender")(
      function* (threadId, input, reference, scope) {
        const key = yield* artifactKey(threadId, scope);
        if (key === undefined) return undefined;
        return yield* Ref.update(htmlRenders, (current) =>
          new Map(current).set(
            key,
            [
              ...(current.get(key) ?? []),
              {
                path: input.path,
                title: input.title,
                height: input.height,
                htmlLength: input.html.length,
                htmlHash: hashText(input.html),
                // Copy the tail so its backing storage cannot retain the entire HTML string.
                htmlEnd: Buffer.from(input.html.slice(-KEPT_HTML_END_LENGTH), "utf16le").toString(
                  "utf16le",
                ),
                reference,
              },
            ].slice(-MAX_KEPT_HTML_RENDERS),
          ),
        );
      },
    ),
    takeHtmlRender: Effect.fn("McpProviderSessions.takeHtmlRender")(
      function* (threadId, input, reported, scope) {
        const key = yield* artifactKey(threadId, scope);
        if (key === undefined) return undefined;
        return yield* Ref.modify(htmlRenders, (current) => {
          const kept = current.get(key) ?? [];
          const index =
            reported === undefined
              ? matchingPageIndex(kept, input)
              : kept.findIndex((page) => page.reference.attachmentId === reported.attachmentId);
          if (index === -1) {
            return [undefined, current];
          }
          const rest = kept.filter((_, keptIndex) => keptIndex !== index);
          const next = new Map(current);
          if (rest.length === 0) {
            next.delete(key);
          } else {
            next.set(key, rest);
          }
          return [kept[index]!.reference, next];
        });
      },
    ),
    toolResultEpoch: Effect.fn("McpProviderSessions.toolResultEpoch")(function* (threadId, scope) {
      const key = yield* artifactKey(threadId, scope);
      if (key === undefined) return 0;
      return yield* Ref.get(toolResultState).pipe(
        Effect.map((state) => state.epochs.get(key) ?? 0),
      );
    }),
    recordToolResult: Effect.fn("McpProviderSessions.recordToolResult")(
      function* (threadId, toolName, input, output, options) {
        const key = yield* artifactKey(threadId, options);
        if (key === undefined) return;
        const providerSessionId = options?.providerSessionId;
        if (providerSessionId !== undefined && options?.runtimeSessionId === undefined) {
          const current = (yield* Ref.get(sessions)).get(sessionKey(threadId));
          if (current !== undefined && current.providerSessionId !== providerSessionId) return;
        }
        const canonicalTool = resolveT3McpToolId(toolName) ?? toolName;
        const entry: KeptToolResult = {
          toolName: canonicalTool,
          inputHash: hashToolInput(input),
          outputJson: stableStringify(output),
          output,
        };
        const expectedEpoch = options?.epoch;
        yield* Ref.update(toolResultState, (state) => {
          // A handler finishing after its turn closed must not populate the next turn.
          if (expectedEpoch !== undefined && (state.epochs.get(key) ?? 0) !== expectedEpoch) {
            return state;
          }
          const entries = new Map(state.entries);
          entries.set(key, withinLimits([...(entries.get(key) ?? []), entry]));
          return { ...state, entries };
        });
      },
    ),
    takeToolResult: Effect.fn("McpProviderSessions.takeToolResult")(
      function* (threadId, toolName, input, reported, scope) {
        const key = yield* artifactKey(threadId, scope);
        if (key === undefined) return undefined;
        const canonicalTool = resolveT3McpToolId(toolName) ?? toolName;
        return yield* Ref.modify(toolResultState, (state) => {
          const kept = state.entries.get(key) ?? [];
          const index = matchingToolResultIndex(kept, canonicalTool, input, reported);
          if (index === -1) {
            return [undefined, state];
          }
          const rest = kept.filter((_, keptIndex) => keptIndex !== index);
          const entries = new Map(state.entries);
          if (rest.length === 0) {
            entries.delete(key);
          } else {
            entries.set(key, rest);
          }
          return [kept[index]!.output, { ...state, entries }];
        });
      },
    ),
    clearToolResults: Effect.fn("McpProviderSessions.clearToolResults")(
      function* (threadId, scope) {
        const key = yield* artifactKey(threadId, scope);
        if (key === undefined) return undefined;
        return yield* Ref.update(toolResultState, (state) => clearThreadToolResults(state, key));
      },
    ),
    recordApprovalRequest: Effect.fn("McpProviderSessions.recordApprovalRequest")(
      function* (threadId, request, scope) {
        const key = yield* artifactKey(threadId, scope);
        if (key === undefined) return "";
        return yield* randomUuidV4.pipe(
          Effect.tap((id) =>
            Ref.update(approvalRequests, (current) =>
              new Map(current).set(
                key,
                [...(current.get(key) ?? []), { ...request, id }].slice(
                  -MAX_KEPT_APPROVAL_REQUESTS,
                ),
              ),
            ),
          ),
        );
      },
    ),
    findApprovalRequest: Effect.fn("McpProviderSessions.findApprovalRequest")(
      function* (threadId, message, scope) {
        const key = yield* artifactKey(threadId, scope);
        if (key === undefined) return undefined;
        return yield* Ref.get(approvalRequests).pipe(
          Effect.map((current) => current.get(key)?.find((kept) => kept.message === message)),
        );
      },
    ),
    forgetApprovalRequest: Effect.fn("McpProviderSessions.forgetApprovalRequest")(
      function (threadId, id, scope) {
        return Effect.asVoid(takeApprovalRequest(threadId, id, scope));
      },
    ),
    recoversToolResultImages: Effect.fn("McpProviderSessions.recoversToolResultImages")(
      function (providerInstanceId) {
        return Ref.update(toolResultImagesRecoveredBy, (current) =>
          new Set(current).add(providerInstanceId),
        );
      },
    ),
    areToolResultImagesRecovered: Effect.fn("McpProviderSessions.areToolResultImagesRecovered")(
      function (providerInstanceId) {
        return Ref.get(toolResultImagesRecoveredBy).pipe(
          Effect.map((current) => current.has(providerInstanceId)),
        );
      },
    ),
    showsApprovalRequests: Effect.fn("McpProviderSessions.showsApprovalRequests")(
      function (providerInstanceId) {
        return Ref.update(approvalRequestsShownBy, (current) =>
          new Set(current).add(providerInstanceId),
        );
      },
    ),
    areApprovalRequestsShown: Effect.fn("McpProviderSessions.areApprovalRequestsShown")(
      function (providerInstanceId) {
        return Ref.get(approvalRequestsShownBy).pipe(
          Effect.map((current) => current.has(providerInstanceId)),
        );
      },
    ),
    answerApprovalRequests: Effect.fn("McpProviderSessions.answerApprovalRequests")(
      function* (threadId, message, approved, scope) {
        const key = yield* artifactKey(threadId, scope);
        if (key === undefined) return undefined;
        return yield* Ref.update(approvalRequests, (current) => {
          const kept = current.get(key);
          // A request's first answer stands.
          const waits = (request: KeptApprovalRequest) =>
            request.message === message && request.approved === undefined;
          if (kept === undefined || !kept.some(waits)) return current;
          return new Map(current).set(
            key,
            kept.map((request) => (waits(request) ? { ...request, approved } : request)),
          );
        });
      },
    ),
    takeApprovalRequest: Effect.fn("McpProviderSessions.takeApprovalRequest")(takeApprovalRequest),
  });
});

export const layer = Layer.effect(McpProviderSessions, make);
