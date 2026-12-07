import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  formatGuestCount,
  formatGuestLinkDeadline,
  formatGuestLinkExpiry,
  formatGuestLinkRemaining,
  formatGuestShareDuration,
  guestLinkExpiresAt,
  guestShareExtendErrorMessage,
  isCurrentGuestLink,
} from "@t3tools/client-runtime/state/guest-share";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { GuestMessageId, GuestShareId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  GUEST_SHARE_DURATIONS,
  guestShareExpirationTime,
  guestShareExpiryFrom,
  guestShareParticipants,
  type GuestShareDuration,
  type ThreadGuestShare,
} from "@t3tools/contracts/guestShare";
import { msg, T, useGT, useMessages, plural, part } from "gt-react";
import { CheckIcon, CopyIcon, UserIcon } from "lucide-react";
import { useId, useRef, useState } from "react";
import * as Atom from "effect/reactivity/Atom";
import { flushSync } from "react-dom";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useDeadlinePassed } from "~/hooks/useDeadline";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { useQuietThreadProjection } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { DialogWindow } from "../DialogWindow";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { useAssetUrls } from "~/assets/assetUrls";
import { type ChatFileAttachment, isImageAttachment } from "../../types";
import { buildExpandedImagePreview, type ExpandedImagePreview } from "./ExpandedImagePreview";
import { GuestMessageAttachments } from "./GuestMessageAttachments";
import { GuestMessageName, guestBubbleClassName } from "./guestMessageStyle";
import { guestShareDialog } from "./guestShareDialogState";

const NO_THREAD = Atom.make(null);
const selectGuestShare = (thread: EnvironmentThreadStructure | null) =>
  thread?.projection.thread.guestShare ?? null;

function useThreadGuestShare(threadRef: ScopedThreadRef | null): ThreadGuestShare | null {
  return useAtomValue(
    threadRef === null ? NO_THREAD : environmentThreadDetails.quietThreadAtom(threadRef),
    selectGuestShare,
  );
}

export function GuestShareDialogHost() {
  const request = useAtomValue(guestShareDialog.atom);
  if (request === null) return null;
  const close = () => guestShareDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <GuestShareDialog threadRef={request.threadRef} onClose={close} />
    </DialogWindow>
  );
}

type CreateState =
  | { readonly status: "idle" }
  | { readonly status: "creating" }
  | { readonly status: "created"; readonly url: string; readonly share: ThreadGuestShare }
  | { readonly status: "failed"; readonly message: string };

function GuestShareDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const thread = useQuietThreadProjection(threadRef)?.projection.thread ?? null;
  const currentShare = thread?.guestShare ?? null;
  const shareExpired = useDeadlinePassed(
    currentShare === null ? null : Date.parse(currentShare.expiresAt),
  );
  const activeShare = shareExpired ? null : currentShare;
  const reusable = activeShare?.reusable === true;
  const hasPendingMessages =
    !reusable && currentShare?.messages.some((message) => message.status === "pending");
  const canCreate = useAtomValue(
    serverEnvironment.createGuestShare.permissionAtom(threadRef.environmentId),
  );
  const createGuestShare = useAtomCommand(serverEnvironment.createGuestShare, {
    reportFailure: false,
  });
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "guest link",
      unavailableMessage: msg("Clipboard API is unavailable while copying guest link."),
      failureMessage: msg("Failed to copy guest link to the clipboard."),
    },
  });
  const [state, setState] = useState<CreateState>({ status: "idle" });
  const [duration, setDuration] = useState<GuestShareDuration>(1);
  const createdExpired = useDeadlinePassed(
    state.status === "created" ? guestLinkExpiresAt(state.share, currentShare) : null,
  );
  const createdLinkIsCurrent = useAtomValue(
    environmentThreadDetails.threadAtom(threadRef),
    (detail) =>
      state.status === "created" &&
      isCurrentGuestLink(state.share, detail?.projection.thread ?? null),
  );
  const createdLink =
    state.status === "created" && !createdExpired && createdLinkIsCurrent ? state : null;

  const create = async () => {
    setState({ status: "creating" });
    const result = await createGuestShare({
      environmentId: threadRef.environmentId,
      input: reusable
        ? { threadId: threadRef.threadId, existingShareId: activeShare.id }
        : { threadId: threadRef.threadId, reusable: true, duration },
    });
    if (result._tag === "Success") {
      setState({ status: "created", url: result.value.url, share: result.value.share });
      return;
    }
    if (isAtomCommandInterrupted(result)) {
      setState({ status: "idle" });
      return;
    }
    const error = squashAtomCommandFailure(result);
    setState({
      status: "failed",
      message: error instanceof Error ? error.message : gt`Could not create a guest link.`,
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && state.status !== "creating") onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Share with guest</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Guests can see the thread, including command output and agent reasoning. Each guest
              message needs your approval.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {createdLink !== null ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  aria-label={gt`Guest link`}
                  value={createdLink.url}
                  onFocus={(event) => event.currentTarget.select()}
                />
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => copyToClipboard(createdLink.url)}
                >
                  {isCopied ? <CheckIcon /> : <CopyIcon />}
                  {isCopied ? gt`Copied` : gt({ context: "verb, copy the link" })`Copy`}
                </Button>
              </div>
              <p className="text-muted-foreground text-sm">
                {createdLink.share.reusable === true
                  ? gt`Anyone with the link can join.`
                  : gt`The link works once and expires in 24 hours.`}
              </p>
            </div>
          ) : activeShare !== null ? (
            <p className="text-muted-foreground text-sm">
              {reusable ? gt`Guest link active` : gt`A new link ends the current one.`}
            </p>
          ) : null}
          {createdLink === null && !reusable ? (
            <GuestShareDurationSelect
              label={gt`Expires after`}
              value={duration}
              onChange={setDuration}
              disabled={state.status === "creating"}
            />
          ) : null}
          {hasPendingMessages ? (
            <p className="text-muted-foreground text-sm">
              {gt`Send or dismiss pending guest messages in the thread before creating a new link.`}
            </p>
          ) : null}
          {state.status === "failed" ? (
            <p role="alert" className="text-destructive text-xs">
              {state.message}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          {createdLink !== null ? (
            <Button size="sm" onClick={onClose}>
              <T context="button that closes the dialog">Done</T>
            </Button>
          ) : (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={onClose}
                disabled={state.status === "creating"}
              >
                <T>Cancel</T>
              </Button>
              <Button
                size="sm"
                onClick={() => void create()}
                disabled={
                  !canCreate || thread === null || hasPendingMessages || state.status === "creating"
                }
              >
                {state.status === "creating"
                  ? reusable
                    ? gt`Loading…`
                    : gt`Creating...`
                  : reusable
                    ? gt`Show link`
                    : gt`Create link`}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function GuestShareDurationSelect(props: {
  readonly label: string;
  readonly value: GuestShareDuration;
  readonly onChange: (duration: GuestShareDuration) => void;
  readonly disabled: boolean;
  readonly autoFocus?: boolean;
}) {
  const m = useMessages();
  const id = useId();
  const items = GUEST_SHARE_DURATIONS.map((value) => ({
    value,
    label: formatGuestShareDuration(value, m),
  }));
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{props.label}</Label>
      <Select<GuestShareDuration>
        items={items}
        value={props.value}
        disabled={props.disabled}
        onValueChange={(value) => {
          if (value !== null) props.onChange(value);
        }}
      >
        <SelectTrigger id={id} autoFocus={props.autoFocus}>
          <SelectValue />
        </SelectTrigger>
        <SelectPopup>
          {items.map(({ value, label }) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

export function StopSharingButton({
  threadRef,
  shareId,
  onStopped,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly shareId: GuestShareId;
  readonly onStopped?: () => void;
}) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const closeGuestShare = useOrchestrationCommand(threadEnvironment.closeGuestShare, {
    label: "stop guest share",
  });
  const [closing, setClosing] = useState(false);
  return (
    <Button
      size="xs"
      variant="ghost-muted"
      disabled={closing || !canOperate}
      onClick={async () => {
        setClosing(true);
        const result = await closeGuestShare({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, shareId },
        });
        setClosing(false);
        if (result._tag === "Success") onStopped?.();
        else if (!isAtomCommandInterrupted(result)) {
          toastManager.add(
            stackedThreadToast({ type: "error", title: gt`Could not stop sharing` }),
          );
        }
      }}
    >
      <T>Stop sharing</T>
    </Button>
  );
}

export function GuestShareIndicator({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const share = useThreadGuestShare(threadRef);
  if (share === null) return null;
  return <GuestShareDetails key={share.id} threadRef={threadRef} share={share} />;
}

function GuestShareDetails({
  threadRef,
  share,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly share: ThreadGuestShare;
}) {
  const gt = useGT();
  const m = useMessages();
  const locale = useFormattingLocale();
  const nowMinute = useNowMinute();
  const deadline = guestShareExpirationTime(share.expiresAt);
  const expired = useDeadlinePassed(deadline);
  const canExtend = useAtomValue(
    serverEnvironment.extendGuestShare.permissionAtom(threadRef.environmentId),
  );
  const canCreate = useAtomValue(
    serverEnvironment.createGuestShare.permissionAtom(threadRef.environmentId),
  );
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const extendGuestShare = useAtomCommand(serverEnvironment.extendGuestShare, {
    reportFailure: false,
  });
  const showGuestLink = useAtomCommand(serverEnvironment.createGuestShare, {
    reportFailure: false,
  });
  const closeGuestShare = useOrchestrationCommand(threadEnvironment.closeGuestShare, {
    label: "stop guest share",
  });
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "guest link",
      unavailableMessage: msg("Clipboard API is unavailable while copying guest link."),
      failureMessage: msg("Failed to copy guest link to the clipboard."),
    },
  });
  const [open, setOpen] = useState(false);
  const [extending, setExtending] = useState(false);
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [duration, setDuration] = useState<GuestShareDuration>(1);
  const [busy, setBusy] = useState(false);
  const [extendFailure, setExtendFailure] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [linkFailure, setLinkFailure] = useState<string | null>(null);
  const extendTriggerRef = useRef<HTMLButtonElement>(null);
  const showLinkRef = useRef<HTMLButtonElement>(null);
  const guests = guestShareParticipants(share);
  const reusable = share.reusable === true;
  const canExtendLink = reusable && canExtend && !expired && deadline !== null;
  const canCopyLink = reusable && canCreate && !expired;

  const closeExtend = () => {
    setExtending(false);
    extendTriggerRef.current?.focus();
  };
  /**
   * Extending to "never" removes the row that holds the Extend trigger, so focus moves to the
   * link action instead of falling out of the dialog.
   */
  const focusAfterExtend = () => {
    const target =
      duration === "never"
        ? (showLinkRef.current ?? document.querySelector<HTMLElement>('[data-slot="dialog-popup"]'))
        : extendTriggerRef.current;
    target?.focus();
  };
  const extend = async () => {
    if (busy || !canExtendLink) return;
    setBusy(true);
    setExtendFailure(null);
    const result = await extendGuestShare({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, shareId: share.id, duration },
    });
    if (result._tag === "Success") {
      // Commit before focusing: a still-disabled button cannot take focus.
      flushSync(() => {
        setBusy(false);
        setExtending(false);
      });
      focusAfterExtend();
      return;
    }
    setBusy(false);
    if (!isAtomCommandInterrupted(result)) {
      setExtendFailure(guestShareExtendErrorMessage(squashAtomCommandFailure(result), m));
    }
  };
  const showLink = async () => {
    if (busy || !canCopyLink) return;
    setBusy(true);
    setLinkFailure(null);
    const result = await showGuestLink({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, existingShareId: share.id },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setLink(result.value.url);
      return;
    }
    if (isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    setLinkFailure(error instanceof Error ? error.message : gt`Could not show the guest link.`);
  };
  const stopSharing = async () => {
    if (busy || !canOperate) return;
    setBusy(true);
    const result = await closeGuestShare({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, shareId: share.id },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setConfirmingStop(false);
      setOpen(false);
    } else if (!isAtomCommandInterrupted(result)) {
      toastManager.add(stackedThreadToast({ type: "error", title: gt`Could not stop sharing` }));
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (busy) return;
        if (nextOpen) {
          setExtending(false);
          setConfirmingStop(false);
          setDuration(1);
          setExtendFailure(null);
          setLinkFailure(null);
          setLink(null);
        }
        setOpen(nextOpen);
      }}
    >
      <div className="flex min-w-0 max-w-[60%] items-center gap-1 text-muted-foreground text-xs">
        <UserIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">
          {expired
            ? gt`Guest link expired`
            : share.guestName === null
              ? gt`Guest link active`
              : gt`${{ guestName: share.guestName }} is a guest`}
        </span>
        <DialogTrigger
          render={<Button size="xs" variant="ghost-muted" />}
          aria-label={gt`Guest link details`}
        >
          {gt`Details`}
        </DialogTrigger>
      </div>
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{gt`Guest link details`}</DialogTitle>
          <DialogDescription>
            {expired
              ? gt`Guest link expired`
              : formatGuestLinkRemaining(share.expiresAt, Date.parse(`${nowMinute}Z`), locale, m)}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {deadline !== null && !expired ? (
            <div className="flex items-center justify-between gap-2">
              <p className="text-muted-foreground text-xs">
                {gt`Guest link expires ${{ date: formatGuestLinkDeadline(share.expiresAt, locale) }}`}
              </p>
              {canExtendLink ? (
                <Button
                  ref={extendTriggerRef}
                  size="xs"
                  variant={extending ? "secondary" : "outline"}
                  aria-expanded={extending}
                  onClick={() => {
                    if (extending) {
                      closeExtend();
                      return;
                    }
                    setExtendFailure(null);
                    setExtending(true);
                  }}
                >
                  {gt`Extend`}
                </Button>
              ) : null}
            </div>
          ) : null}
          {extending && canExtendLink ? (
            <div className="flex flex-col gap-3 rounded-lg border border-border p-3">
              <GuestShareDurationSelect
                label={gt`Extend by`}
                value={duration}
                disabled={busy}
                autoFocus
                onChange={(value) => {
                  setDuration(value);
                  setExtendFailure(null);
                }}
              />
              <p className="text-muted-foreground text-xs">
                {duration === "never"
                  ? formatGuestLinkExpiry(
                      guestShareExpiryFrom(share.expiresAt, duration),
                      locale,
                      m,
                    )
                  : gt`New expiry: ${{
                      date: formatGuestLinkExpiry(
                        guestShareExpiryFrom(share.expiresAt, duration),
                        locale,
                        m,
                      ),
                    }}`}
              </p>
              {extendFailure !== null ? (
                <p role="alert" className="text-destructive text-xs">
                  {extendFailure}
                </p>
              ) : null}
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="outline" disabled={busy} onClick={closeExtend}>
                  <T>Cancel</T>
                </Button>
                <Button size="sm" disabled={busy} onClick={() => void extend()}>
                  {gt({ context: "confirm the extension" })`Extend`}
                </Button>
              </div>
            </div>
          ) : null}
          <section>
            <h3 className="font-medium text-sm">{formatGuestCount(guests.length, m)}</h3>
            {guests.length > 0 ? (
              <ul className="mt-1 divide-y divide-border text-sm">
                {guests.map((guest) => (
                  <li key={guest.id} dir="auto" className="wrap-anywhere py-2">
                    {guest.name}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
          {canCopyLink ? (
            link === null ? (
              <Button
                ref={showLinkRef}
                size="sm"
                variant="outline"
                className="w-full"
                disabled={busy}
                onClick={() => void showLink()}
              >
                {gt`Show link`}
              </Button>
            ) : (
              // Copying needs a fresh click: a clipboard write after the link's request came back
              // is no longer tied to a user gesture, which Safari and Firefox refuse.
              <div className="flex items-center gap-2">
                <Input
                  readOnly
                  aria-label={gt`Guest link`}
                  value={link}
                  onFocus={(event) => event.currentTarget.select()}
                />
                <Button size="sm" variant="outline" onClick={() => copyToClipboard(link)}>
                  {isCopied ? <CheckIcon /> : <CopyIcon />}
                  {isCopied ? gt`Copied` : gt({ context: "verb, copy the link" })`Copy`}
                </Button>
              </div>
            )
          ) : null}
          {linkFailure !== null ? (
            <p role="alert" className="text-destructive text-xs">
              {linkFailure}
            </p>
          ) : null}
        </DialogPanel>
        {canOperate ? (
          <DialogFooter>
            <Button
              size="sm"
              variant="destructive-outline"
              disabled={busy}
              onClick={() => setConfirmingStop(true)}
            >
              <T>Stop sharing</T>
            </Button>
          </DialogFooter>
        ) : null}
      </DialogPopup>
      <AlertDialog
        open={confirmingStop}
        onOpenChange={(nextOpen) => {
          if (!busy) setConfirmingStop(nextOpen);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{gt`Stop sharing?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {gt`Everyone using the link loses access.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose
              disabled={busy}
              render={<Button variant="outline" size="sm" disabled={busy} />}
            >
              <T>Cancel</T>
            </AlertDialogClose>
            <Button
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() => void stopSharing()}
            >
              <T>Stop sharing</T>
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </Dialog>
  );
}

/**
 * A guest's messages wait at the end of the timeline until the owner sends or dismisses each one.
 * Sent ones then show in the timeline as normal user messages with the guest's name.
 */
export function GuestPendingMessages({
  threadRef,
  onImageExpand,
  onFileOpen,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onImageExpand: (preview: ExpandedImagePreview) => void;
  readonly onFileOpen: (attachment: ChatFileAttachment) => void;
}) {
  const gt = useGT();
  const share = useThreadGuestShare(threadRef);
  const canOperate = useEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope);
  const resolveGuestMessage = useOrchestrationCommand(threadEnvironment.resolveGuestMessage, {
    label: "resolve guest message",
  });
  const [busyIds, setBusyIds] = useState<ReadonlySet<GuestMessageId>>(new Set());
  const pending = share?.messages.filter((message) => message.status === "pending") ?? [];
  // The files are the thread's attachments, which the owner's environment serves like any other.
  const images = pending.flatMap((message) => message.attachments ?? []).filter(isImageAttachment);
  const imageUrls = useAssetUrls(
    threadRef.environmentId,
    images.map((image) => ({ _tag: "attachment" as const, attachmentId: image.id })),
  );
  const imageUrlById = new Map(
    images.flatMap((image, index) => {
      const url = imageUrls[index];
      return url ? [[image.id, url] as const] : [];
    }),
  );
  if (share === null || pending.length === 0) return null;
  const fallbackGuestName = share.guestName ?? gt`Guest`;
  const openImage = (attachment: ChatAttachment) => {
    const preview = buildExpandedImagePreview(
      images.map((image) => ({ ...image, previewUrl: imageUrlById.get(image.id) ?? "" })),
      attachment.id,
    );
    if (preview) onImageExpand(preview);
  };

  const resolve = async (guestMessageId: GuestMessageId, decision: "send" | "dismiss") => {
    setBusyIds((ids) => new Set(ids).add(guestMessageId));
    await resolveGuestMessage({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, guestMessageId, decision },
    });
    setBusyIds((ids) => {
      const next = new Set(ids);
      next.delete(guestMessageId);
      return next;
    });
  };

  return (
    <ol
      className="chat-content-lane flex flex-col gap-4 pb-4"
      aria-label={gt`${plural(
        { count: pending.length },
        {
          one: part`${{ count: pending.length }} guest message waiting`,
          other: part`${{ count: pending.length }} guest messages waiting`,
        },
      )}`}
      aria-live="polite"
    >
      {pending.map((message) => {
        const busy = busyIds.has(message.id);
        const guestName = message.guest?.name ?? fallbackGuestName;
        return (
          <li key={message.id} className="flex flex-col items-end gap-1">
            <GuestMessageName name={guestName} />
            <div
              className={cn(
                "flex min-w-0 max-w-[80%] flex-col gap-2 rounded-2xl p-3 text-foreground",
                guestBubbleClassName(true),
              )}
            >
              <GuestMessageAttachments
                attachments={message.attachments ?? []}
                imageUrl={(attachment) => imageUrlById.get(attachment.id)}
                onOpenImage={openImage}
                onOpenFile={onFileOpen}
              />
              {message.text ? (
                <p className="text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {message.text}
                </p>
              ) : null}
            </div>
            {canOperate ? (
              <div className="flex items-center gap-1 pe-1">
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={busy}
                  aria-label={gt`Dismiss message from ${{ guestName }}`}
                  onClick={() => void resolve(message.id, "dismiss")}
                >
                  <T>Dismiss</T>
                </Button>
                <Button
                  size="xs"
                  disabled={busy}
                  aria-label={gt`Send message from ${{ guestName }}`}
                  onClick={() => void resolve(message.id, "send")}
                >
                  <T>Send</T>
                </Button>
              </div>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
