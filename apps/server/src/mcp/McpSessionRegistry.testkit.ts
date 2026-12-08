import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { McpThreadInvocationScope } from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";

export const layer = Layer.sync(McpSessionRegistry.McpSessionRegistry, () => {
  const environmentId = EnvironmentId.make("environment:mcp-test");
  const issued = new Map<string, McpThreadInvocationScope>();
  let nextId = 0;
  return McpSessionRegistry.McpSessionRegistry.of({
    issue: (request) =>
      Effect.sync(() => {
        const { threadId, providerInstanceId, runtimeSessionId } = request;
        const providerSessionId = `mcp-test:${++nextId}`;
        const capabilities = request.capabilities ?? new Set();
        const thread = {
          threadId,
          providerSessionId,
          providerInstanceId,
          ...(runtimeSessionId === undefined ? {} : { runtimeSessionId }),
          subagent: request.subagent === true,
        };
        issued.set(providerSessionId, {
          environmentId,
          requestNamespace: providerSessionId,
          thread,
          client: undefined,
          capabilities,
          issuedAt: 0,
        });
        return {
          config: {
            environmentId,
            ...thread,
            endpoint: "http://127.0.0.1/mcp",
            authorizationHeader: `Bearer ${providerSessionId}`,
            browserToolsAvailable: request.browserToolsAvailable ?? true,
          },
        };
      }),
    resolve: (token) => Effect.sync(() => issued.get(token)),
    refresh: (token, access) =>
      Effect.sync(() => {
        const scope = issued.get(token);
        if (scope === undefined || access === undefined) return scope;
        const updated = {
          ...scope,
          thread: { ...scope.thread, subagent: access.subagent },
          capabilities: access.capabilities,
        };
        issued.set(token, updated);
        return updated;
      }),
    touch: () => Effect.void,
    revokeProviderSession: (id) => Effect.sync(() => void issued.delete(id)),
    revokeThread: (threadId) =>
      Effect.sync(() => {
        for (const [id, scope] of issued) {
          if (scope.thread.threadId === threadId) issued.delete(id);
        }
      }),
    revokeAll: Effect.sync(() => issued.clear()),
  });
});
