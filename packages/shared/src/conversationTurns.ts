import { assistantCitationsToPlainText, splitsSurrogatePair } from "./assistantCitations.ts";
import { replaceComposerContextReferences } from "./composerContextReferences.ts";

export function deriveConversationTurns<Row, Message extends { readonly role: string }>(
  rows: ReadonlyArray<Row>,
  getMessage: (row: Row) => Message | undefined,
) {
  const turns: Array<{ rowIndex: number; user: Message; assistant: Message | null }> = [];
  for (const [rowIndex, row] of rows.entries()) {
    const message = getMessage(row);
    if (message?.role === "user") {
      turns.push({ rowIndex, user: message, assistant: null });
    } else if (message?.role === "assistant") {
      const turn = turns.at(-1);
      if (turn) turn.assistant = message;
    }
  }
  return turns;
}

export function conversationTurnPreviewText(
  markdown: string | null,
  toPlainText: (markdown: string) => string,
  userMessage = false,
) {
  if (markdown === null) return null;
  const source = userMessage
    ? assistantCitationsToPlainText(replaceComposerContextReferences(markdown, (ref) => ref.label))
    : markdown;
  const limit = 1_500;
  const preview = toPlainText(
    source.slice(0, splitsSurrogatePair(source, limit) ? limit - 1 : limit),
  );
  return preview.length > 0 ? preview : null;
}
