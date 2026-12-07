import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ComponentProps } from "react";
import { View } from "react-native";

import { ThreadGuestShareBar, useThreadGuestShare } from "./ThreadGuestShareBar";
import { ThreadSideChatsRow } from "./ThreadSideChatsRow";

export function ThreadComposerStatusRows(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly canOperateThread: boolean;
  readonly sideChats: ComponentProps<typeof ThreadSideChatsRow>["sideChats"];
  readonly onCloseSideChats?: (() => void) | undefined;
}) {
  const share = useThreadGuestShare(props.threadRef);
  const hasSideChats = props.sideChats.length > 0;
  if (share === null && !hasSideChats) return null;

  return (
    <View className="py-1">
      {props.threadRef !== null && share !== null ? (
        <ThreadGuestShareBar
          threadRef={props.threadRef}
          share={share}
          canOperateThread={props.canOperateThread}
        />
      ) : null}
      {hasSideChats ? (
        <ThreadSideChatsRow sideChats={props.sideChats} onClose={props.onCloseSideChats} />
      ) : null}
    </View>
  );
}
