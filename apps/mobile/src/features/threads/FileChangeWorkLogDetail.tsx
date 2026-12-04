import { StackActions, useNavigation } from "@react-navigation/native";
import { formatDiffCount } from "@t3tools/client-runtime/diff-count";
import {
  fileChangeErrorMessage,
  turnItemDetailRevision,
} from "@t3tools/client-runtime/work-log/item-detail";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { resolveWorkspaceRelativeFilePath } from "../files/filePath";
import { type ToolCallReviewTarget } from "../review/useReviewToolCall";

export function FileChangeWorkLogDetail(props: {
  readonly row: OrchestrationV2ProjectedTurnItem;
  readonly environmentId: EnvironmentId;
  readonly viaEnvironmentId?: EnvironmentId;
  readonly workspaceRoot?: string | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { row, environmentId, viaEnvironmentId, workspaceRoot } = props;
  const item = row.item;
  if (item.type !== "file_change") return null;
  const relative = (path: string) => resolveWorkspaceRelativeFilePath(workspaceRoot, path) ?? path;
  const changes = item.changes ?? [];
  const paths = changes.length > 1 || changes.some((change) => change.oldPath) ? changes : [];
  const error = fileChangeErrorMessage(item);
  const canOpen = item.status !== "failed" && item.errorMessage === undefined;
  const hasCounts = item.additions !== undefined || item.deletions !== undefined;
  const toolCall: ToolCallReviewTarget = {
    itemId: row.sourceItemId,
    revision: turnItemDetailRevision(item),
    cwd: workspaceRoot ?? null,
    ...(viaEnvironmentId === undefined ? {} : { linkedEnvironmentId: environmentId }),
  };
  return (
    <View className="ml-7 gap-1 pb-1">
      <View className="flex-row flex-wrap items-center gap-2">
        <Text selectable className="min-w-0 shrink font-mono text-xs text-foreground-muted">
          {relative(item.fileName)}
        </Text>
        {hasCounts ? (
          <View className="flex-row gap-1">
            <Text className="font-mono text-xs text-adaptive-emerald-700-300">
              +{formatDiffCount(item.additions ?? 0)}
            </Text>
            <Text className="font-mono text-xs text-adaptive-rose-700-300">
              −{formatDiffCount(item.deletions ?? 0)}
            </Text>
          </View>
        ) : null}
        {canOpen ? (
          <Button
            tone="secondary"
            label={gt`Open diff`}
            onPress={() =>
              navigation.dispatch(
                StackActions.push("ThreadReview", {
                  environmentId: viaEnvironmentId ?? environmentId,
                  threadId: row.sourceThreadId,
                  toolCall,
                }),
              )
            }
          />
        ) : null}
      </View>
      {paths.slice(0, 6).map(({ path, oldPath, operation }) => (
        <Text
          key={JSON.stringify([path, oldPath, operation])}
          numberOfLines={1}
          className="font-mono text-xs text-foreground-muted"
        >
          {oldPath ? `${relative(oldPath)} → ${relative(path)}` : relative(path)}
        </Text>
      ))}
      {!canOpen ? (
        <Text selectable className="text-xs text-danger-foreground">
          {error || gt`File edit failed`}
        </Text>
      ) : null}
    </View>
  );
}
