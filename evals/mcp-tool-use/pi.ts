/** The background Bash tools, results and instructions T3 gives Pi, from this checkout. */
import * as Schema from "effect/Schema";

import {
  promotedText,
  startedText,
} from "../../packages/provider-pi/src/server/backgroundBash/foreground.ts";
import { registerBashTools } from "../../packages/provider-pi/src/server/backgroundBash/index.ts";
import { loadMcpBridge } from "../../packages/provider-pi/src/server/mcpBridge.testkit.ts";

const Moved = Schema.Struct({
  reason: Schema.Literals(["action", "waitFor", "steer"]),
  seconds: Schema.Number,
  output: Schema.String,
});
const decodeMoved = Schema.decodeUnknownSync(Moved);

export const piContext = async () => {
  const tools: Array<{ name: string; description: string; input_schema: unknown }> = [];
  registerBashTools({
    registerTool: (tool) => {
      tools.push({
        name: tool.name,
        description: tool.description,
        // TypeBox schemas carry symbols that the API request must not.
        input_schema: JSON.parse(JSON.stringify(tool.parameters)),
      });
    },
  });
  const bridge = await loadMcpBridge({
    modern: true,
    toolSearchAvailable: true,
    backgroundWait: true,
  });
  const context = {
    model: { api: "anthropic-messages" },
    ui: {
      notify: (message: string) => {
        throw new Error(message);
      },
    },
  };
  await bridge.handlers.get("session_start")?.({ systemPrompt: "" }, context);
  const prompt = await bridge.handlers.get("before_agent_start")?.({ systemPrompt: "" }, context);
  if (prompt === undefined) throw new Error("T3's Pi extension no longer adds instructions.");
  return {
    tools,
    instructions: prompt.systemPrompt.trim(),
    /** T3 tools Pi lists up front; it finds the rest with tool_search, which is left out here. */
    directT3Tools: new Set(
      bridge.tools.filter((tool) => tool.exposure === "direct").map((tool) => tool.name),
    ),
  };
};
export type PiContext = Awaited<ReturnType<typeof piContext>>;

type BashInput = Readonly<Record<string, unknown>>;

export const startedResult = (id: string, input: BashInput) => startedText(id, input.hold === true);

/** Pi's answer to a foreground command moved to the background. */
export const movedResult = (id: string, input: BashInput, value: unknown) => {
  const { reason, seconds, output } = decodeMoved(value);
  return promotedText(
    { task: { id }, elapsedMs: seconds * 1000, reason },
    {
      waitFor: typeof input.waitFor === "string" ? input.waitFor : undefined,
      matched: reason === "waitFor",
    },
    output,
  );
};
