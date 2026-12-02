import { expect, it } from "vite-plus/test";

import { deriveConversationTurns } from "./conversationTurns.ts";

it("uses the last assistant message before the next prompt as the reply preview", () => {
  const earlierReply = { role: "assistant", text: "Finishing an earlier turn" };
  const first = { role: "user", text: "Fix the build" };
  const progress = { role: "assistant", text: "Checking the logs" };
  const reply = { role: "assistant", text: "Fixed the build" };
  const second = { role: "user", text: "Run the tests" };
  expect(
    deriveConversationTurns(
      [earlierReply, first, progress, null, reply, second],
      (row) => row ?? undefined,
    ),
  ).toEqual([
    { rowIndex: 1, user: first, assistant: reply },
    { rowIndex: 5, user: second, assistant: null },
  ]);
});
