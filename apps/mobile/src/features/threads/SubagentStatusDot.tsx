import { View } from "react-native";

import { cn } from "../../lib/cn";
import type { SubagentRowTone } from "./threadAgentsPresentation";

type StatusDotTone = SubagentRowTone | "approval" | "input";

const TONE_CLASS = {
  approval: "bg-warning-foreground",
  input: "bg-adaptive-indigo-600-300",
  working: "bg-adaptive-sky-600-400",
  completed: "bg-adaptive-emerald-600-400",
  failed: "bg-adaptive-rose-600-400",
  stopped: "bg-foreground-muted",
} as const satisfies Record<StatusDotTone, string>;

export const SUBAGENT_TONE_TEXT_CLASS = {
  approval: "text-warning-foreground",
  input: "text-adaptive-indigo-600-300",
  working: "text-adaptive-sky-600-400",
  completed: "text-adaptive-emerald-600-400",
  failed: "text-adaptive-rose-600-400",
  stopped: "text-foreground-muted",
} as const satisfies Record<StatusDotTone, string>;

export function SubagentStatusDot({
  tone,
  placement = "inline",
}: {
  readonly tone: StatusDotTone;
  readonly placement?: "inline" | "sheet";
}) {
  return (
    <View
      className={cn(
        "shrink-0 rounded-full",
        placement === "sheet" ? "h-2 w-2" : "h-1.5 w-1.5",
        TONE_CLASS[tone],
      )}
    />
  );
}
