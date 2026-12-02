import {
  threadErrorText,
  type EnvironmentThreadState,
  type ThreadHistoryGapSeam,
} from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT, useMessages } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

export interface ThreadHistoryControls {
  readonly cursor: string | null;
  readonly hasMoreHistory: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly hasDeferredTurnWork: boolean;
  readonly gaps: ReadonlyArray<ThreadHistoryGapSeam>;
  readonly onLoadGap: (seamItemId: string) => Promise<unknown>;
  readonly onLoadEarlier: () => Promise<boolean>;
  readonly onLoadThrough: (entryId: string) => Promise<boolean>;
}

export function useThreadHistoryControls(
  target: ScopedThreadRef | null,
  history: EnvironmentThreadState["history"],
  hasDeferredTurnWork = false,
): ThreadHistoryControls | undefined {
  const m = useMessages();
  const loadEarlierHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  const gaps = history.gaps ?? [];
  if (
    target === null ||
    (!history.hasMoreHistory && history.error === null && gaps.length === 0 && !hasDeferredTurnWork)
  )
    return undefined;

  const load = async (throughEntryId?: string) => {
    const result = await loadEarlierHistory({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        ...(throughEntryId === undefined ? {} : { throughEntryId, detach: true }),
      },
    });
    return (
      result._tag === "Success" && (result.value._tag === "loaded" || result.value._tag === "busy")
    );
  };
  return {
    cursor: history.historyCursor,
    hasMoreHistory: history.hasMoreHistory,
    loading: history.loading,
    error: history.error === null ? null : threadErrorText(history.error, m),
    gaps,
    hasDeferredTurnWork,
    onLoadGap: (gapSeamItemId) =>
      loadEarlierHistory({
        environmentId: target.environmentId,
        input: { threadId: target.threadId, gapSeamItemId },
      }),
    onLoadEarlier: () => load(),
    onLoadThrough: load,
  };
}

export function ThreadHistoryLoadControl(
  props: ThreadHistoryControls & { readonly kind?: "turns" },
) {
  const gt = useGT();
  const loadLabel = props.kind === "turns" ? gt`Load earlier turns` : gt`Load earlier activity`;
  const loadingLabel =
    props.kind === "turns" ? gt`Loading earlier turns…` : gt`Loading earlier activity…`;
  if (!props.hasMoreHistory && props.error === null) return null;
  return (
    <View className="mb-3 items-center gap-1.5 px-2">
      {props.hasMoreHistory ? (
        <View className="self-center">
          <Button
            label={props.loading ? loadingLabel : loadLabel}
            tone="secondary"
            size={props.kind === "turns" ? "large" : undefined}
            accessibilityLabel={loadLabel}
            disabled={props.loading}
            onPress={() => void props.onLoadEarlier()}
            icon="chevron.up"
            loading={props.loading}
          />
        </View>
      ) : null}
      {props.error !== null ? (
        <Text accessibilityRole="alert" className="text-center text-xs text-foreground-muted">
          {props.error}
        </Text>
      ) : null}
    </View>
  );
}
