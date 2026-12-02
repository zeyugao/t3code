import {
  threadErrorText,
  type EnvironmentThreadState,
} from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts";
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
  readonly onLoadEarlier: () => Promise<boolean>;
  readonly onLoadThrough: (entryId: string) => Promise<boolean>;
}

export function useThreadHistoryControls(
  target: ScopedThreadRef | null,
  history: EnvironmentThreadState["history"],
): ThreadHistoryControls | undefined {
  const m = useMessages();
  const loadEarlierHistory = useAtomCommand(threadEnvironment.loadEarlierHistory, {
    label: "load earlier thread history",
    reportFailure: false,
  });
  if (target === null || (!history.hasMoreHistory && history.error === null)) return undefined;

  const load = async (throughEntryId?: string) => {
    const result = await loadEarlierHistory({
      environmentId: target.environmentId,
      input: {
        threadId: target.threadId,
        ...(throughEntryId === undefined ? {} : { throughEntryId }),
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
    onLoadEarlier: () => load(),
    onLoadThrough: load,
  };
}

export function ThreadHistoryLoadControl(
  props: ThreadHistoryControls & { readonly kind?: "turns" },
) {
  const gt = useGT();
  const loadLabel = props.kind === "turns" ? gt("Load earlier turns") : gt("Load earlier activity");
  const loadingLabel =
    props.kind === "turns" ? gt("Loading earlier turns…") : gt("Loading earlier activity…");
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
