import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  formatGuestCount,
  formatGuestLinkDeadline,
  formatGuestLinkExpiry,
  formatGuestLinkRemaining,
  guestShareExtendErrorMessage,
} from "@t3tools/client-runtime/state/guest-share";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { GuestShareId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  guestShareExpirationTime,
  guestShareExpiryFrom,
  guestShareParticipants,
  type GuestShareDuration,
  type ThreadGuestMessage,
  type ThreadGuestShare,
} from "@t3tools/contracts/guestShare";
import * as Atom from "effect/reactivity/Atom";
import { type M, useMessages, msg, useGT } from "gt-react-native";
import { type ReactNode, useMemo, useState } from "react";
import { Platform, ScrollView, Share, View } from "react-native";

import { Button } from "../../components/ui/Button";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useDeadlinePassed, useNowMinuteMs } from "../../lib/clock";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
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
      get(environmentThreadDetails.quietThreadAtom(ref))?.projection.thread.guestShare ?? null;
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

function alertOnFailure(failureTitle: string, result: AtomCommandResult<unknown, unknown>, m: M) {
  if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    Dialog.alert(failureTitle, errorDisplayMessage(error, m) ?? m(msg("Try again.")));
  }
}

/** Asks, then ends the thread's guest link. */
export function useStopGuestSharing(onStopped?: () => void) {
  const gt = useGT();
  const m = useMessages();
  const closeGuestShare = useAtomCommand(threadEnvironment.closeGuestShare, "stop guest sharing");
  const [busy, setBusy] = useState(false);
  const stopSharing = ({ environmentId, threadId }: ScopedThreadRef, shareId: GuestShareId) =>
    Dialog.confirm({
      title: gt`Stop sharing?`,
      message: gt`Everyone using the link loses access.`,
      confirmText: gt`Stop sharing`,
      destructive: true,
      onConfirm: () => {
        if (busy) return;
        setBusy(true);
        void closeGuestShare({ environmentId, input: { threadId, shareId } }).then((result) => {
          setBusy(false);
          if (result._tag === "Success") onStopped?.();
          alertOnFailure(gt`Could not stop sharing`, result, m);
        });
      },
    });
  return { stopSharing, busy };
}

export function ThreadGuestShareBar(props: {
  readonly threadRef: ScopedThreadRef;
  readonly share: ThreadGuestShare;
  readonly canOperateThread: boolean;
}) {
  const { threadRef, share } = props;
  const gt = useGT();
  const [viewingShareId, setViewingShareId] = useState<ThreadGuestShare["id"] | null>(null);
  const expired = useDeadlinePassed(guestShareExpirationTime(share.expiresAt));
  return (
    <View className="flex-row items-center gap-2 px-4">
      <SymbolView name="person.2" size={12} tintColorClassName="accent-foreground-muted" />
      <Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines={1}>
        {expired
          ? gt`Guest link expired`
          : share.guestName === null
            ? gt`Guest link active`
            : gt`${{ guestName: share.guestName }} is a guest`}
      </Text>
      <Button
        label={gt`Details`}
        accessibilityLabel={gt`Guest link details`}
        tone="text"
        onPress={() => setViewingShareId(share.id)}
      />
      {viewingShareId === share.id ? (
        <GuestShareDetails
          threadRef={threadRef}
          share={share}
          canOperateThread={props.canOperateThread}
          onClose={() => setViewingShareId(null)}
        />
      ) : null}
    </View>
  );
}

function GuestShareDetails({
  threadRef,
  share,
  canOperateThread,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly share: ThreadGuestShare;
  readonly canOperateThread: boolean;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const nowMs = useNowMinuteMs();
  const { stopSharing, busy: stopping } = useStopGuestSharing();
  const extendGuestShare = useAtomCommand(serverEnvironment.extendGuestShare, {
    reportFailure: false,
  });
  const showGuestLink = useAtomCommand(serverEnvironment.createGuestShare, {
    reportFailure: false,
  });
  const canExtend = useAtomValue(
    serverEnvironment.extendGuestShare.permissionAtom(threadRef.environmentId),
  );
  const canCreate = useAtomValue(
    serverEnvironment.createGuestShare.permissionAtom(threadRef.environmentId),
  );
  const [requesting, setRequesting] = useState(false);
  const busy = requesting || stopping;
  const [extending, setExtending] = useState(false);
  const [duration, setDuration] = useState<GuestShareDuration>(1);
  const [extendError, setExtendError] = useState<string | null>(null);
  const deadline = guestShareExpirationTime(share.expiresAt);
  const expired = useDeadlinePassed(deadline);
  const guests = guestShareParticipants(share);
  const reusable = share.reusable === true;
  const canExtendLink = reusable && canExtend && !expired && deadline !== null;
  const canCopyLink = reusable && canCreate && !expired;

  const extend = async () => {
    if (busy || !canExtendLink) return;
    setRequesting(true);
    setExtendError(null);
    const result = await extendGuestShare({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, shareId: share.id, duration },
    });
    setRequesting(false);
    if (result._tag === "Success") {
      setExtending(false);
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      setExtendError(guestShareExtendErrorMessage(squashAtomCommandFailure(result), messages));
    }
  };
  /** The link's credential is never stored, so each use asks the server to sign it again. */
  const withGuestLink = async (use: (url: string) => void) => {
    if (busy || !canCopyLink) return;
    setRequesting(true);
    const result = await showGuestLink({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, existingShareId: share.id },
    });
    setRequesting(false);
    if (result._tag === "Success") {
      use(result.value.url);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    Dialog.alert(
      gt`Could not get the guest link`,
      errorDisplayMessage(error, messages) ?? gt`Try again.`,
    );
  };

  return (
    <Sheet title={gt`Guest link details`} onClose={onClose} dismissDisabled={busy}>
      <ScrollView
        contentInsetAdjustmentBehavior={Platform.OS === "ios" ? "automatic" : "never"}
        contentContainerClassName="gap-4 px-5 pt-4 pb-6"
      >
        <View className="gap-1">
          <Text accessibilityRole="header" className="font-t3-medium text-foreground">
            {expired
              ? gt`Guest link expired`
              : formatGuestLinkRemaining(share.expiresAt, nowMs, locale, messages)}
          </Text>
          {deadline !== null && !expired ? (
            <View className="flex-row items-center justify-between gap-2">
              <Text className="min-w-0 flex-1 text-sm text-foreground-muted">
                {gt`Guest link expires ${{ date: formatGuestLinkDeadline(share.expiresAt, locale) }}`}
              </Text>
              {canExtendLink && !extending ? (
                <Button
                  label={gt`Extend`}
                  tone="text"
                  onPress={() => {
                    setExtendError(null);
                    setExtending(true);
                  }}
                />
              ) : null}
            </View>
          ) : null}
        </View>
        {extending && canExtendLink ? (
          <View className="gap-3 rounded-2xl border border-border p-3">
            <ThreadGuestShareDuration
              label={gt`Extend by`}
              value={duration}
              disabled={busy}
              onChange={(value) => {
                setExtendError(null);
                setDuration(value);
              }}
            />
            <Text className="text-sm text-foreground-muted">
              {duration === "never"
                ? formatGuestLinkExpiry(
                    guestShareExpiryFrom(share.expiresAt, duration),
                    locale,
                    messages,
                  )
                : gt`New expiry: ${{
                    date: formatGuestLinkExpiry(
                      guestShareExpiryFrom(share.expiresAt, duration),
                      locale,
                      messages,
                    ),
                  }}`}
            </Text>
            {extendError !== null ? (
              <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
                {extendError}
              </Text>
            ) : null}
            <View className="flex-row justify-end gap-2">
              <Button
                label={gt`Cancel`}
                tone="secondary"
                disabled={busy}
                onPress={() => setExtending(false)}
              />
              <Button
                label={gt({ context: "confirm the extension" })`Extend`}
                tone="primary"
                disabled={busy}
                onPress={() => void extend()}
              />
            </View>
          </View>
        ) : null}
        <View className="gap-1">
          <Text accessibilityRole="header" className="font-t3-medium text-foreground">
            {formatGuestCount(guests.length, messages)}
          </Text>
          {guests.map((guest) => (
            <Text key={guest.id} className="border-b border-border py-2 text-base text-foreground">
              {guest.name}
            </Text>
          ))}
        </View>
        {canCopyLink ? (
          <View className="flex-row gap-2">
            <View className="flex-1">
              <Button
                label={gt({ context: "verb, copy the link" })`Copy link`}
                icon="doc.on.doc"
                size="large"
                fullWidth
                disabled={busy}
                onPress={() =>
                  void withGuestLink((url) => {
                    void tryCopyTextWithHaptic(url, { target: "guest link" }).then((copied) => {
                      if (!copied) Dialog.alert(gt`Could not copy`, gt`Try again.`);
                    });
                  })
                }
              />
            </View>
            <View className="flex-1">
              <Button
                label={gt`Share`}
                icon="square.and.arrow.up"
                size="large"
                fullWidth
                disabled={busy}
                onPress={() =>
                  void withGuestLink((url) => {
                    // Android ignores `url`; iOS turns a `message` URL into plain text.
                    Share.share(Platform.OS === "ios" ? { url } : { message: url }).catch(
                      (cause: unknown) => {
                        console.error("Failed to share guest link.", cause);
                        Dialog.alert(gt`Could not share the link`, gt`Copy it instead.`);
                      },
                    );
                  })
                }
              />
            </View>
          </View>
        ) : null}
        {canOperateThread ? (
          <Button
            label={gt`Stop sharing`}
            tone="danger"
            size="large"
            fullWidth
            disabled={busy}
            onPress={() => stopSharing(threadRef, share.id)}
          />
        ) : null}
      </ScrollView>
    </Sheet>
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
  const m = useMessages();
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
      m,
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
