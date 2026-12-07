import type { ScopedThreadRef } from "@t3tools/contracts";
import { View } from "react-native";

import { useSideChats } from "../../state/entities";
import { ThreadGuestShareBar, useThreadGuestShare } from "./ThreadGuestShareBar";
import { ThreadSideChatsRow } from "./ThreadSideChatsRow";

export function ThreadComposerStatusRows(props: {
  readonly threadRef: ScopedThreadRef;
  readonly detailRef: ScopedThreadRef | null;
  readonly canOperateThread: boolean;
  readonly showSideChats: boolean;
}) {
  const share = useThreadGuestShare(props.detailRef);
  const sideChats = useSideChats(props.threadRef);
  const hasSideChats = props.showSideChats && sideChats.length > 0;
  if (share === null && !hasSideChats) return null;

  return (
    <View className="py-1">
      {props.detailRef !== null && share !== null ? (
        <ThreadGuestShareBar
          threadRef={props.detailRef}
          share={share}
          canOperateThread={props.canOperateThread}
        />
      ) : null}
      {hasSideChats ? <ThreadSideChatsRow sideChats={sideChats} /> : null}
    </View>
  );
}
