import { useAtomValue } from "@effect/atom-react";
import {
  formatGuestLinkDeadline,
  formatGuestShareDuration,
  guestLinkExpiresAt,
  guestShareExtendErrorMessage,
  isCurrentGuestLink,
} from "@t3tools/client-runtime/state/guest-share";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  GUEST_SHARE_DURATIONS,
  guestShareExpirationTime,
  type ChatAttachment,
  type GuestMessageId,
  type GuestShareDuration,
  type ScopedThreadRef,
  type ThreadGuestShare,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, plural, part } from "gt-react";
import { CheckIcon, CopyIcon, UserIcon } from "lucide-react";
import { useId, useState } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useDeadlinePassed } from "~/hooks/useDeadline";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useQuietThreadProjection } from "~/state/entities";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails, threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { cn } from "~/lib/utils";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useAssetUrls } from "~/assets/assetUrls";
import { type ChatFileAttachment, isImageAttachment } from "../../types";
import { buildExpandedImagePreview, type ExpandedImagePreview } from "./ExpandedImagePreview";
import { GuestMessageAttachments } from "./GuestMessageAttachments";
import { GuestMessageName, guestBubbleClassName } from "./guestMessageStyle";
import { guestShareDialogThreadAtom } from "./guestShareDialogState";

function useThreadGuestShare(threadRef: ScopedThreadRef | null): ThreadGuestShare | null {
  return useQuietThreadProjection(threadRef)?.projection.thread.guestShare ?? null;
}

export function GuestShareDialogHost() {
  const threadRef = useAtomValue(guestShareDialogThreadAtom);
  if (threadRef === null) return null;
  return (
    <GuestShareDialog
      key={`${threadRef.environmentId}:${threadRef.threadId}`}
      threadRef={threadRef}
      onClose={() => appAtomRegistry.set(guestShareDialogThreadAtom, null)}
    />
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
        <SelectTrigger id={id}>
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

/** Header status for a shared thread, with the way to end the share. */
export function GuestShareIndicator({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const share = useThreadGuestShare(threadRef);
  const deadline = share === null ? null : guestShareExpirationTime(share.expiresAt);
  const expired = useDeadlinePassed(deadline);
  const canExtend = useAtomValue(
    serverEnvironment.extendGuestShare.permissionAtom(threadRef.environmentId),
  );
  const closeGuestShare = useOrchestrationCommand(threadEnvironment.closeGuestShare, {
    label: "stop guest share",
  });
  const [busy, setBusy] = useState(false);
  const [editingShareId, setEditingShareId] = useState<ThreadGuestShare["id"] | null>(null);
  if (share === null) return null;
  const status = expired
    ? gt`Guest link expired`
    : deadline === null
      ? gt`Never expires`
      : share.reusable === true
        ? gt`Guest link expires ${{ date: formatGuestLinkDeadline(share.expiresAt, locale) }}`
        : share.guestName !== null
          ? gt`${{ guestName: share.guestName }} is a guest`
          : gt`Guest link active`;
  return (
    <div className="flex min-w-0 max-w-[60%] items-center gap-1 text-muted-foreground text-xs">
      <UserIcon aria-hidden className="size-3.5 shrink-0" />
      <SharedTooltipTrigger render={<span className="truncate" tabIndex={0} />} label={status}>
        {status}
      </SharedTooltipTrigger>
      {share.reusable === true && canExtend && !expired && deadline !== null ? (
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={busy}
          aria-label={gt`Extend guest link`}
          onClick={() => setEditingShareId(share.id)}
        >
          <T>Extend</T>
        </Button>
      ) : null}
      <Button
        size="xs"
        variant="ghost-muted"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          await closeGuestShare({
            environmentId: threadRef.environmentId,
            input: { threadId: threadRef.threadId },
          });
          setBusy(false);
        }}
      >
        <T>Stop sharing</T>
      </Button>
      {editingShareId === share.id && deadline !== null ? (
        <GuestShareExtensionDialog
          threadRef={threadRef}
          share={share}
          onClose={() => setEditingShareId(null)}
        />
      ) : null}
    </div>
  );
}

function GuestShareExtensionDialog({
  threadRef,
  share,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly share: ThreadGuestShare;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const expired = useDeadlinePassed(guestShareExpirationTime(share.expiresAt));
  const extend = useAtomCommand(serverEnvironment.extendGuestShare, { reportFailure: false });
  const [duration, setDuration] = useState<GuestShareDuration>(1);
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const submit = async () => {
    if (expired || saving) return;
    setSaving(true);
    setFailure(null);
    const result = await extend({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, shareId: share.id, duration },
    });
    setSaving(false);
    if (result._tag === "Success") {
      onClose();
    } else if (!isAtomCommandInterrupted(result)) {
      setFailure(guestShareExtendErrorMessage(squashAtomCommandFailure(result), m));
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogPopup className="max-w-sm">
        <DialogHeader>
          <DialogTitle>
            <T>Extend guest link</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-2">
            <GuestShareDurationSelect
              label={gt`Extend by`}
              value={duration}
              disabled={saving}
              onChange={(value) => {
                setDuration(value);
                setFailure(null);
              }}
            />
            {failure !== null || expired ? (
              <p role="alert" className="text-destructive text-xs">
                {failure ?? gt`Guest link expired`}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button size="sm" variant="outline" disabled={saving} onClick={onClose}>
            <T>Cancel</T>
          </Button>
          <Button size="sm" disabled={saving || expired} onClick={() => void submit()}>
            <T>Extend</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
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
