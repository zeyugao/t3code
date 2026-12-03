import { toolCallDiff } from "@t3tools/client-runtime/work-log/tool-call-diff";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { FILE_HEADERS_ONLY, formatPatch, structuredPatch } from "diff";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { MessageResolver } from "../../i18n/messages";

type FileChange = Extract<OrchestrationV2TurnItem, { type: "file_change" }>;

const decodeLegacyClaudeEdit = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.optional(Schema.String),
      filePath: Schema.String,
      content: Schema.optional(Schema.String),
      structuredPatch: Schema.mutable(
        Schema.Array(
          Schema.Struct({
            oldStart: Schema.Number,
            oldLines: Schema.Number,
            newStart: Schema.Number,
            newLines: Schema.Number,
            lines: Schema.mutable(Schema.Array(Schema.String)),
          }),
        ),
      ),
    }),
  ),
);

export function reviewToolCallDiff(
  item: Pick<
    FileChange,
    "nativeItemRef" | "fileName" | "diffStr" | "changes" | "oldStr" | "newStr"
  >,
  cwd: string | undefined,
  messages: MessageResolver,
) {
  // Older Claude sessions recorded the tool result instead of its unified patch.
  if (item.nativeItemRef?.driver !== "claudeAgent" || !item.diffStr?.trimStart().startsWith("{")) {
    return toolCallDiff(item, cwd, messages);
  }
  const result = Option.getOrUndefined(decodeLegacyClaudeEdit(item.diffStr));
  if (!result) return toolCallDiff(item, cwd, messages);

  const patch =
    result.structuredPatch.length === 0 && result.type === "create" && result.content !== undefined
      ? structuredPatch("/dev/null", result.filePath, "", result.content)
      : {
          oldFileName: result.filePath,
          newFileName: result.filePath,
          oldHeader: undefined,
          newHeader: undefined,
          hunks: result.structuredPatch,
        };
  return toolCallDiff(
    { ...item, diffStr: patch.hunks.length > 0 ? formatPatch(patch, FILE_HEADERS_ONLY) : "" },
    cwd,
    messages,
  );
}
