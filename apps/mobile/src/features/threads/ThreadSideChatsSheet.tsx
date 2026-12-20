import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  sideChatStatusLabel,
  sideChatStatusOf,
  sortSideChats,
} from "@t3tools/client-runtime/state/side-chats";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import type { ComponentProps, ReactNode } from "react";
import { type Pressable, ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { SheetPane } from "../../components/ui/SheetPane";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ListSection } from "../../components/ui/ListSection";
import { Menu } from "../../components/ui/Menu";
import { RowPressable } from "../../components/ui/RowPressable";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { cn } from "../../lib/cn";
import { useSideChats } from "../../state/entities";
import { useThreadListActions } from "../home/useThreadListActions";
import { SUBAGENT_TONE_TEXT_CLASS, SubagentStatusDot } from "./SubagentStatusDot";
import { useOpenThreadInspector, useReturnToThread } from "./thread-inspector-navigation";

type DeleteAccessibility = Pick<
  ComponentProps<typeof Pressable>,
  "accessibilityActions" | "onAccessibilityAction"
>;

function SideChatDeleteMenu(props: {
  readonly chat: EnvironmentThreadShell;
  readonly onDelete: (chat: EnvironmentThreadShell) => void;
  readonly children: (accessibility: DeleteAccessibility) => ReactNode;
}) {
  const gt = useGT();
  const label = gt`Delete side chat`;
  const remove = () => props.onDelete(props.chat);
  return (
    <Menu
      shouldOpenOnLongPress
      title={props.chat.title}
      actions={[{ id: "delete", title: label, image: "trash", attributes: { destructive: true } }]}
      onPressAction={({ nativeEvent }) => {
        if (nativeEvent.event === "delete") remove();
      }}
    >
      {props.children({
        accessibilityActions: [{ name: "delete", label }],
        onAccessibilityAction: ({ nativeEvent }) => {
          if (nativeEvent.actionName === "delete") remove();
        },
      })}
    </Menu>
  );
}

export function ThreadSideChatsSheet({
  route,
  onPreview,
}: StaticScreenProps<ScopedThreadRef> & {
  readonly onPreview?: (target: ScopedThreadRef) => void;
}) {
  const sideChats = sortSideChats(useSideChats(route.params));
  const navigation = useNavigation();
  const openInspector = useOpenThreadInspector();
  const openThread = useReturnToThread();
  const gt = useGT();
  const messages = useMessages();
  const { bottom } = useSafeAreaInsets();
  const { confirmDeleteThread } = useThreadListActions();
  const openSideChat = (chat: EnvironmentThreadShell) => {
    const target = { environmentId: chat.environmentId, threadId: chat.id };
    if (onPreview) return onPreview(target);
    if (!openInspector(route.params, { ...target, type: "thread" })) openThread(target);
  };

  return (
    <SheetPane surface={onPreview ? "screen" : "sheet"}>
      {onPreview ? (
        <AppBar title={gt`Side chats`} />
      ) : (
        <SheetHeader title={gt`Side chats`} onClose={() => navigation.goBack()} />
      )}
      <ScreenContent insetHorizontal={!!onPreview}>
        <ScrollView
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="px-5 pt-4"
          contentContainerStyle={{ paddingBottom: Math.max(bottom, 16) + 8 }}
        >
          {sideChats.length === 0 ? (
            <Text className="pt-6 text-center text-sm text-foreground-muted">{gt`No side chats`}</Text>
          ) : (
            <ListSection>
              {sideChats.map((chat, index) => {
                const status = sideChatStatusOf(chat);
                const tone = status === "idle" ? "stopped" : status;
                const label = sideChatStatusLabel(status, messages);
                return (
                  <SideChatDeleteMenu key={chat.id} chat={chat} onDelete={confirmDeleteThread}>
                    {(accessibility) => (
                      <RowPressable
                        {...accessibility}
                        accessibilityRole="button"
                        accessibilityLabel={gt`${{ title: chat.title }}, ${{ status: label }}`}
                        className={cn(
                          "min-h-[44px] flex-row items-center gap-3 px-4 py-3",
                          index > 0 && "border-t border-border",
                        )}
                        onPress={() => openSideChat(chat)}
                      >
                        <SubagentStatusDot tone={tone} placement="sheet" />
                        <Text className="min-w-0 flex-1 font-t3-medium" numberOfLines={1}>
                          {chat.title}
                        </Text>
                        <Text className={cn("text-xs", SUBAGENT_TONE_TEXT_CLASS[tone])}>
                          {label}
                        </Text>
                        <SymbolView
                          name="chevron.right"
                          size={12}
                          tintColorClassName="accent-chevron"
                        />
                      </RowPressable>
                    )}
                  </SideChatDeleteMenu>
                );
              })}
            </ListSection>
          )}
        </ScrollView>
      </ScreenContent>
    </SheetPane>
  );
}
