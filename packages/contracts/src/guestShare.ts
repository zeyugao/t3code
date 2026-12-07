import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { ChatAttachment } from "./chatAttachment.ts";
import {
  GuestMessageId,
  GuestShareId,
  IsoDateTime,
  ThreadId,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";

/**
 * A guest share lets unauthenticated browsers watch a thread over T3 Connect and propose
 * messages the owner must send or dismiss. The thread projection holds this public state; the
 * credentials are derived from the share id with a server key and never stored.
 */
export const GUEST_SHARE_TTL_MS = 24 * 60 * 60 * 1000;
export const GUEST_SHARE_DURATIONS = [1, 2, 3, 5, 7, 14, 30, "year", "never"] as const;
export const GuestShareDuration = Schema.Literals(GUEST_SHARE_DURATIONS);
export type GuestShareDuration = typeof GuestShareDuration.Type;

// Keep the expiry field an ISO timestamp for existing clients and stored thread projections.
export const GUEST_SHARE_NO_EXPIRY = "9999-12-31T23:59:59.000Z";

export function guestShareExpirationTime(expiresAt: string): number | null {
  const time = Date.parse(expiresAt);
  return time >= Date.parse(GUEST_SHARE_NO_EXPIRY) ? null : time;
}

/**
 * The expiry a link gets when `duration` is applied to `from`. Clients preview an extension with
 * the function the server stores it with, so the preview cannot drift from the saved value.
 */
export function guestShareExpiryFrom(from: string, duration: GuestShareDuration): string {
  if (duration === "never") return GUEST_SHARE_NO_EXPIRY;
  return DateTime.formatIso(
    DateTime.add(
      DateTime.makeUnsafe(from),
      duration === "year" ? { years: 1 } : { days: duration },
    ),
  );
}
export const GUEST_MESSAGE_MAX_LENGTH = 4_000;
export const GUEST_NAME_MAX_LENGTH = 40;
export const GUEST_PENDING_MESSAGE_LIMIT = 3;
/** Guests one link may list. Anyone with the link can join, so the roster stops growing here. */
export const GUEST_SHARE_ROSTER_LIMIT = 50;
/** Resolved messages kept so the guest can see what happened to what they sent. */
export const GUEST_RESOLVED_MESSAGE_LIMIT = 20;
/** Files a guest can attach to one message, and their total size. */
export const GUEST_MESSAGE_MAX_ATTACHMENTS = 4;
export const GUEST_MESSAGE_MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
/** Total size of the files in a share's waiting messages, so a guest cannot fill the disk. */
export const GUEST_PENDING_ATTACHMENT_BYTES_LIMIT = 20 * 1024 * 1024;

export const ThreadGuestMessageStatus = Schema.Literals(["pending", "sent", "dismissed"]);
export type ThreadGuestMessageStatus = typeof ThreadGuestMessageStatus.Type;

export const GuestParticipant = Schema.Struct({
  id: Schema.String.check(Schema.isUUID()),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(GUEST_NAME_MAX_LENGTH)),
});
export type GuestParticipant = typeof GuestParticipant.Type;

export const ThreadGuestMessage = Schema.Struct({
  id: GuestMessageId,
  text: Schema.String,
  status: ThreadGuestMessageStatus,
  submittedAt: IsoDateTime,
  /** Legacy one-time shares store the name on the share itself. */
  guest: Schema.optionalKey(GuestParticipant),
  /** The thread's attachments, deleted if the message is dismissed. Absent on older messages. */
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
});
export type ThreadGuestMessage = typeof ThreadGuestMessage.Type;

export const ThreadGuestShare = Schema.Struct({
  id: GuestShareId,
  /** The T3 Connect tunnel hostname the link points at. Guest routes require it to still serve. */
  host: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime,
  reusable: Schema.optionalKey(Schema.Literal(true)),
  /** Set once when a legacy one-time link is redeemed. */
  guestName: Schema.NullOr(TrimmedNonEmptyString),
  guests: Schema.optionalKey(Schema.Array(GuestParticipant)),
  messages: Schema.Array(ThreadGuestMessage),
});
export type ThreadGuestShare = typeof ThreadGuestShare.Type;

export function guestShareParticipants(share: ThreadGuestShare): ReadonlyArray<GuestParticipant> {
  if (share.reusable !== true) {
    return share.guestName === null ? [] : [{ id: share.id, name: share.guestName }];
  }
  // Message attributions recover guests who joined before the roster was stored.
  const guests = new Map(share.guests?.map((guest) => [guest.id, guest]));
  for (const { guest } of share.messages) {
    if (guest !== undefined && !guests.has(guest.id)) guests.set(guest.id, guest);
  }
  return Array.from(guests.values());
}

export const pendingGuestMessageCount = (share: ThreadGuestShare | null | undefined): number =>
  share?.messages.filter((message) => message.status === "pending").length ?? 0;

export const GuestShareCreateInput = Schema.Struct({
  threadId: ThreadId,
  reusable: Schema.optionalKey(Schema.Literal(true)),
  duration: Schema.optionalKey(GuestShareDuration),
  /** Show this reusable link again only while it is still active. */
  existingShareId: Schema.optionalKey(GuestShareId),
});
export type GuestShareCreateInput = typeof GuestShareCreateInput.Type;

export const GuestShareExtendInput = Schema.Struct({
  threadId: ThreadId,
  shareId: GuestShareId,
  duration: GuestShareDuration,
});
export type GuestShareExtendInput = typeof GuestShareExtendInput.Type;

export const GuestShareCreateResult = Schema.Struct({
  url: TrimmedNonEmptyString,
  share: ThreadGuestShare,
});
export type GuestShareCreateResult = typeof GuestShareCreateResult.Type;

/** Threads with a link that has not expired on the host's clock, used or not. */
export const GuestShareListResult = Schema.Struct({
  shares: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      shareId: GuestShareId,
      title: Schema.String,
      guestName: ThreadGuestShare.fields.guestName,
    }),
  ),
});
export type GuestShareListResult = typeof GuestShareListResult.Type;

const GUEST_SHARE_CREATE_MESSAGES = {
  disabled: "Guest links are off. Turn them on in Settings > Labs.",
  connect_unavailable: "Guest links need a running T3 Connect tunnel.",
  thread_unavailable: "This thread cannot be shared.",
  read_failed: "Failed to read the shared thread.",
  changed: "The guest link changed while it was being created.",
} as const;

export class GuestShareCreateError extends Schema.TaggedError<GuestShareCreateError>()(
  "GuestShareCreateError",
  {
    reason: Schema.Literals([
      "disabled",
      "connect_unavailable",
      "thread_unavailable",
      "read_failed",
      "changed",
    ]),
  },
) {
  override get message(): string {
    return GUEST_SHARE_CREATE_MESSAGES[this.reason];
  }
}

export class GuestShareExtendError extends Schema.TaggedError<GuestShareExtendError>()(
  "GuestShareExtendError",
  { reason: Schema.Literals(["disabled", "connect_unavailable", "inactive", "update_failed"]) },
) {
  override get message(): string {
    if (this.reason === "inactive") return "This guest link is no longer active.";
    if (this.reason === "update_failed") return "Could not extend guest link";
    return GUEST_SHARE_CREATE_MESSAGES[this.reason];
  }
}

// The name lands in the agent's attribution line, so it must stay one plain line, and the owner
// reads it, so direction overrides cannot make it look like another name.
const NAME_BREAKING_CHARACTER = /[\p{Cc}\p{Zl}\p{Zp}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

export const GuestRedeemRequest = Schema.Struct({
  credential: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString.check(
    Schema.isMaxLength(GUEST_NAME_MAX_LENGTH),
    Schema.makeFilter((name) => !NAME_BREAKING_CHARACTER.test(name), {
      description: "a single line of text",
    }),
  ),
});
export type GuestRedeemRequest = typeof GuestRedeemRequest.Type;

/**
 * The fields of a guest message. The page posts them as multipart form data, with each file as a
 * `file` part; text can be empty when files are attached.
 */
export const GuestSubmitRequest = Schema.Struct({
  /** The share the page shows, so a message from a page for a replaced link is refused instead
      of reaching the new one. */
  shareId: GuestShareId,
  text: TrimmedString.check(Schema.isMaxLength(GUEST_MESSAGE_MAX_LENGTH)),
});
export type GuestSubmitRequest = typeof GuestSubmitRequest.Type;

export const GUEST_ROUTE_PREFIX = "/api/guest";
/** The guest page and guest routes name the share they mean with this query parameter. */
export const GUEST_SHARE_PARAM = "share";

/**
 * One session cookie per share, so a guest keeps every link they joined on a host, and a page
 * for one share never acts with another share's session.
 */
export const guestSessionCookieName = (shareId: string) => `t3_guest_${shareId}`;
/** Serves one HTML render in the shared thread: `?share=<share id>&item=<turn item id>`. */
export const GUEST_RENDER_ROUTE = `${GUEST_ROUTE_PREFIX}/render`;
/** One item of the shared thread, as an expanded row loads it: `?share=<share id>&item=<id>`. */
export const GUEST_ITEM_ROUTE = `${GUEST_ROUTE_PREFIX}/item`;
/**
 * Older turns of the shared thread, as the owner's "Load earlier turns" pages them:
 * `?share=<share id>&cursor=<history cursor>`.
 */
export const GUEST_HISTORY_ROUTE = `${GUEST_ROUTE_PREFIX}/history`;
/** Server-sent output frames of one command in the shared thread: `?share=<share id>&item=<id>`. */
export const GUEST_COMMAND_OUTPUT_ROUTE = `${GUEST_ROUTE_PREFIX}/command-output`;
/**
 * A file in the shared thread or a guest's waiting message: `?share=<share id>&id=<attachment id>`.
 * Images load inline; other files download.
 */
export const GUEST_ATTACHMENT_ROUTE = `${GUEST_ROUTE_PREFIX}/attachment`;
/**
 * An image file on the host that an agent message in the shared thread embeds:
 * `?share=<share id>&path=<absolute path>`.
 */
export const GUEST_MEDIA_ROUTE = `${GUEST_ROUTE_PREFIX}/media`;
