import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  formatGuestLinkDeadline,
  guestShareExtendErrorMessage,
} from "@t3tools/client-runtime/state/guest-share";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  guestShareExpirationTime,
  type ChatAttachment,
  type GuestShareDuration,
  type ScopedThreadRef,
  type ThreadGuestMessage,
  type ThreadGuestShare,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg, useGT, useMessages } from "gt-react-native";
import { type ReactNode, useMemo, useState } from "react";
import { Platform, ScrollView, View } from "react-native";

import { Button } from "../../components/ui/Button";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { m } from "../../i18n/messages";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useDeadlinePassed } from "../../lib/clock";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { GUEST_PENDING_BUBBLE_CLASS_NAME, GuestMessageName } from "./guestMessageStyle";
import { ThreadGuestShareDuration } from "./ThreadGuestShareDuration";

const NO_GUEST_SHARE_ATOM = Atom.make<ThreadGuestShare | null>(null);

function guestShareAtom(ref: ScopedThreadRef) {
  let previous: ThreadGuestShare | null = null;
  return Atom.make((get) => {
    const next =
      get(environmentThreadDetails.threadAtom(ref))?.projection.thread.guestShare ?? null;
    // The thread record is replaced on unrelated updates; only share changes matter here.
    if (JSON.stringify(next) !== JSON.stringify(previous)) previous = next;
    return previous;
  });
}

export function useThreadGuestShare(threadRef: ScopedThreadRef | null): ThreadGuestShare | null {
  const shareAtom = useMemo(
    () => (threadRef === null ? NO_GUEST_SHARE_ATOM : guestShareAtom(threadRef)),
    [threadRef],
  );
  return useAtomValue(shareAtom);
}

function alertOnFailure(failureTitle: string, result: AtomCommandResult<unknown, unknown>) {
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    Dialog.alert(failureTitle, errorDisplayMessage(error, m) ?? m(msg("Try again.")));
  }
}

/**
 * Owner controls for a guest link, above the composer: who the link is for and a way to stop
 * sharing. Links are created from the thread's menu, see `ThreadGuestShareSheet`. Waiting
 * messages show in the feed, see `ThreadGuestPendingMessage`.
 */
export function ThreadGuestShareBar(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly canOperateThread: boolean;
}) {
  const { threadRef } = props;
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const share = useThreadGuestShare(threadRef);
  const closeGuestShare = useAtomCommand(threadEnvironment.closeGuestShare, "stop guest sharing");
  const extendGuestShare = useAtomCommand(serverEnvironment.extendGuestShare, {
    reportFailure: false,
  });
  const canExtend = useAtomValue(
    serverEnvironment.extendGuestShare.permissionAtom(threadRef?.environmentId ?? null),
  );
  const [busy, setBusy] = useState(false);
  const [extension, setExtension] = useState<{
    shareId: ThreadGuestShare["id"];
    duration: GuestShareDuration;
  } | null>(null);
  const [extendError, setExtendError] = useState<string | null>(null);
  const deadline = share === null ? null : guestShareExpirationTime(share.expiresAt);
  const expired = useDeadlinePassed(deadline);
  if (threadRef === null || !share) return null;

  const disabled = busy || !props.canOperateThread;
  const editing = extension?.shareId === share.id && deadline !== null ? extension : null;
  const extend = async () => {
    if (busy || expired || !canExtend || editing === null) return;
    setBusy(true);
    setExtendError(null);
    const result = await extendGuestShare({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, shareId: share.id, duration: editing.duration },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setExtension(null);
    } else if (!isAtomCommandInterrupted(result)) {
      setExtendError(guestShareExtendErrorMessage(squashAtomCommandFailure(result), messages));
    }
  };
  const stopSharing = () =>
    Dialog.confirm({
      title: gt`Stop sharing?`,
      message: gt`Everyone using the link loses access.`,
      confirmText: gt`Stop sharing`,
      destructive: true,
      onConfirm: () => {
        if (disabled) return;
        setBusy(true);
        void closeGuestShare({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        }).then((result) => {
          setBusy(false);
          alertOnFailure(gt`Could not stop sharing`, result);
        });
      },
    });

  return (
    <View className="flex-row items-center gap-2 px-4 pb-2">
      <SymbolView name="person.2" size={12} tintColorClassName="accent-foreground-muted" />
      <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={2}>
        {expired
          ? gt`Guest link expired`
          : deadline === null
            ? gt`Never expires`
            : share.reusable === true
              ? gt`Guest link expires ${{ date: formatGuestLinkDeadline(share.expiresAt, locale) }}`
              : share.guestName === null
                ? gt`Guest link active`
                : gt`${{ guestName: share.guestName }} is a guest`}
      </Text>
      {share.reusable === true && canExtend && !expired && deadline !== null ? (
        <Button
          label={gt`Extend`}
          accessibilityLabel={gt`Extend guest link`}
          tone="text"
          disabled={busy}
          onPress={() => {
            setExtendError(null);
            setExtension({ shareId: share.id, duration: 1 });
          }}
        />
      ) : null}
      <Button label={gt`Stop sharing`} tone="text" disabled={disabled} onPress={stopSharing} />
      {editing !== null ? (
        <Sheet
          title={gt`Extend guest link`}
          onClose={() => setExtension(null)}
          dismissDisabled={busy}
        >
          <ScrollView
            contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
            contentContainerClassName="gap-4 px-5 pt-4 pb-6"
          >
            <ThreadGuestShareDuration
              label={gt`Extend by`}
              value={editing.duration}
              disabled={busy}
              onChange={(duration) => {
                setExtendError(null);
                setExtension({ shareId: share.id, duration });
              }}
            />
            {extendError !== null || expired ? (
              <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
                {extendError ?? gt`Guest link expired`}
              </Text>
            ) : null}
            <Button
              label={gt`Extend`}
              tone="primary"
              size="large"
              fullWidth
              loading={busy}
              disabled={!canExtend || expired}
              onPress={() => void extend()}
            />
          </ScrollView>
        </Sheet>
      ) : null}
    </View>
  );
}

/**
 * One guest message waiting at the end of the feed until the owner sends or dismisses it. Sent
 * ones then show in the feed as user messages with the guest's name.
 */
export function ThreadGuestPendingMessage(props: {
  readonly threadRef: ScopedThreadRef;
  readonly guestName: string;
  readonly message: ThreadGuestMessage;
  readonly bubbleMaxWidth: number | `${number}%`;
  /** The feed's own attachment rendering, so the owner sees the files before Send. */
  readonly renderAttachments: (attachments: ReadonlyArray<ChatAttachment>) => ReactNode;
}) {
  const { threadRef, guestName, message } = props;
  const gt = useGT();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const resolveGuestMessage = useAtomCommand(
    threadEnvironment.resolveGuestMessage,
    "resolve guest message",
  );
  // One request at a time: a second tap while the first is in flight would double-send.
  const [busy, setBusy] = useState(false);

  const resolve = async (decision: "send" | "dismiss") => {
    if (busy) return;
    setBusy(true);
    const result = await resolveGuestMessage({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        guestMessageId: message.id,
        decision,
        creationSource: "mobile",
      },
    });
    setBusy(false);
    alertOnFailure(
      decision === "send" ? gt`Could not send guest message` : gt`Could not dismiss guest message`,
      result,
    );
  };

  return (
    <View className="items-end pb-5">
      <GuestMessageName name={guestName} />
      <View className={GUEST_PENDING_BUBBLE_CLASS_NAME} style={{ maxWidth: props.bubbleMaxWidth }}>
        {message.text ? (
          <Text selectable className="text-base text-foreground">
            {message.text}
          </Text>
        ) : null}
        {props.renderAttachments(message.attachments ?? [])}
      </View>
      {canOperate ? (
        <View className="mt-1.5 flex-row gap-2">
          <Button
            label={gt`Dismiss`}
            tone="secondary"
            accessibilityLabel={gt`Dismiss message from ${{ guestName }}`}
            disabled={busy}
            onPress={() => void resolve("dismiss")}
          />
          <Button
            label={gt({ context: "verb, button" })`Send`}
            tone="primary"
            accessibilityLabel={gt`Send message from ${{ guestName }}`}
            disabled={busy}
            onPress={() => void resolve("send")}
          />
        </View>
      ) : null}
    </View>
  );
}
