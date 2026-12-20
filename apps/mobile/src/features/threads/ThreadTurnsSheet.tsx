import { useAtomValue } from "@effect/atom-react";
import { LegendList, type LegendListRef } from "@legendapp/list/react-native";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isCompactionCommandMessage } from "@t3tools/contracts/orchestrationV2";
import {
  conversationTurnPreviewText,
  deriveConversationTurns,
} from "@t3tools/shared/conversationTurns";
import { useGT, useLocale, useMessages } from "gt-react-native";
import { useMemo, useRef, useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { SheetPane } from "../../components/ui/SheetPane";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { markdownPlainText } from "../../lib/markdownDocument";
import {
  buildThreadFeed,
  createThreadFeedCache,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { environmentThreadDetails } from "../../state/threads";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import { ThreadHistoryLoadControl, useThreadHistoryControls } from "./ThreadHistoryControls";

type ThreadTurnsTarget = ScopedThreadRef & { readonly currentPromptId: MessageId | null };

export function ThreadTurnsSheet({
  route,
  presentation,
}: StaticScreenProps<ThreadTurnsTarget> & {
  readonly presentation?: "sheet" | "inspector";
}) {
  const isInspector = presentation === "inspector";
  const target = route.params;
  const navigation = useNavigation();
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  const insets = useSafeAreaInsets();
  const history = useThreadHistoryControls(
    target,
    useAtomValue(environmentThreadDetails.historyAtom(target)),
  );
  const items = useAtomValue(environmentThreadDetails.visibleTurnItemsAtom(target));
  const { attempts, nodes } = useQuietThreadStructure(target)?.projection ?? {};
  const [cache] = useState(createThreadFeedCache);
  const turns = useMemo(
    () =>
      deriveConversationTurns(
        buildThreadFeed(items, { attempts, nodes, cache, locale, resolve }),
        (entry) => (entry.type === "message" ? entry.message : undefined),
      ).filter(({ user }) => !isCompactionCommandMessage(user)),
    [attempts, cache, items, locale, nodes, resolve],
  );
  const [selectedId, setSelectedId] = useState(target.currentPromptId);
  const activeIndex = turns.findIndex((turn) => turn.user.id === selectedId);
  const currentIndex = activeIndex >= 0 ? activeIndex : turns.length - 1;
  const list = useRef<LegendListRef>(null);
  const [opening] = useState(() => {
    const turn = turns[currentIndex];
    return currentIndex > 0 && turn
      ? { key: turn.user.id, scrollIndex: { index: currentIndex, viewPosition: 0.4 } }
      : undefined;
  });
  const title = gt({ context: "conversation turn navigation" })`Turns`;
  return (
    <SheetPane surface={isInspector ? "screen" : "sheet"}>
      {isInspector ? (
        <AppBar title={title} />
      ) : (
        <SheetHeader title={title} onClose={() => navigation.goBack()} />
      )}
      <ScreenContent insetHorizontal={isInspector}>
        <LegendList
          ref={list}
          renderScrollComponent={NativeScrollView}
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingTop: 12,
            paddingBottom: Math.max(insets.bottom, 16),
          }}
          data={turns}
          estimatedItemSize={84}
          keyExtractor={(turn) => turn.user.id}
          extraData={currentIndex}
          initialScrollIndex={opening?.scrollIndex}
          onReady={() => {
            if (!opening) return;
            // The sheet's final viewport can be smaller than the one used for initial placement.
            void list.current?.scrollToKey({
              key: opening.key,
              viewPosition: opening.scrollIndex.viewPosition,
              animated: false,
            });
          }}
          maintainVisibleContentPosition
          onStartReachedThreshold={1}
          onStartReached={() =>
            history?.hasMoreHistory && history.error === null ? history.onLoadEarlier() : undefined
          }
          ListHeaderComponent={
            history ? <ThreadHistoryLoadControl {...history} kind="turns" /> : null
          }
          ListEmptyComponent={
            <Text className="py-6 text-center text-sm text-foreground-muted">
              {gt`No turns in the loaded conversation`}
            </Text>
          }
          renderItem={({ item: { user, assistant }, index }) => {
            const text = conversationTurnPreviewText(
              resolveUserMessagePresentation(user).text,
              markdownPlainText,
              true,
            );
            const reply = conversationTurnPreviewText(assistant?.text ?? null, markdownPlainText);
            return (
              <SelectionRow
                title={text ?? (user.attachments?.length ? gt`Attachment` : gt`User message`)}
                subtitle={reply ?? undefined}
                subtitleNumberOfLines={3}
                selected={index === currentIndex}
                isFirst={index === 0}
                isLast={index === turns.length - 1}
                onPress={() => {
                  requestThreadMessageJump(
                    scopedThreadKey(target.environmentId, target.threadId),
                    user.id,
                  );
                  if (isInspector) setSelectedId(user.id);
                  else navigation.goBack();
                }}
              />
            );
          }}
        />
      </ScreenContent>
    </SheetPane>
  );
}
