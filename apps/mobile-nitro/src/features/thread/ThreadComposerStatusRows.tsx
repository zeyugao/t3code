import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef, ThreadGuestShare } from "@t3tools/contracts";
import { View } from "nitro-ui-renderer";

import { environmentThreadShells } from "../../state/threads.ts";
import { ThreadGuestShareBar } from "./ThreadGuestShareBar.tsx";
import { ThreadSideChatsRow } from "./ThreadSideChatsRow.tsx";

export function ThreadComposerStatusRows(props: {
  readonly threadRef: ScopedThreadRef;
  readonly share: ThreadGuestShare | null;
}) {
  const sideChats = useAtomValue(environmentThreadShells.sideChatsAtom(props.threadRef));
  if (props.share === null && sideChats.length === 0) return null;

  return (
    <View>
      {props.share !== null ? (
        <ThreadGuestShareBar threadRef={props.threadRef} share={props.share} />
      ) : null}
      {sideChats.length > 0 ? <ThreadSideChatsRow sideChats={sideChats} /> : null}
    </View>
  );
}
