import {
  type GuestShareDuration,
  GuestShareExtendError,
  guestShareExpirationTime,
  managedCapabilityDenial,
  type OrchestrationV2AppThread,
  type ServerConfig,
  type ThreadGuestShare,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import { type M, msg, part, plural } from "gt-i18n";

import { errorDisplayMessage } from "../errors/translatable.ts";

const isGuestShareExtendError = Schema.is(GuestShareExtendError);

/**
 * Whether an environment offers "Share with guest": the user may create links there, and its
 * Guest links beta is on (Settings > Labs). The server refuses links while the beta is off.
 * Guests arrive through T3 Connect, so a policy that turns Connect off hides sharing too.
 */
export function canShareWithGuest(
  permitted: boolean,
  config:
    | {
        readonly settings: Pick<ServerConfig["settings"], "guestSharingEnabled">;
        readonly managedPolicy?: ServerConfig["managedPolicy"];
      }
    | undefined,
) {
  return (
    permitted &&
    config?.settings.guestSharingEnabled === true &&
    managedCapabilityDenial(config.managedPolicy, "connect") === undefined
  );
}

export function isCurrentGuestLink(
  share: ThreadGuestShare,
  thread: OrchestrationV2AppThread | null,
) {
  if (thread === null) return true;
  if (thread.archivedAt !== null || thread.deletedAt !== null) return false;
  const current = thread.guestShare;
  return (
    DateTime.toEpochMillis(thread.updatedAt) < Date.parse(share.createdAt) ||
    (current?.id === share.id && (current.reusable === true || current.guestName === null))
  );
}

export function guestLinkExpiresAt(share: ThreadGuestShare, current: ThreadGuestShare | null) {
  return guestShareExpirationTime(current?.id === share.id ? current.expiresAt : share.expiresAt);
}

export function guestShareExtendErrorMessage(error: unknown, resolve: M): string {
  const fallback = () => resolve(msg("Could not extend guest link"));
  if (isGuestShareExtendError(error) && error.reason === "update_failed") return fallback();
  return errorDisplayMessage(error, resolve) ?? fallback();
}

export function formatGuestShareDuration(duration: GuestShareDuration, resolve: M): string {
  if (duration === "never") return resolve(msg("Never expires"));
  if (duration === "year") return resolve(msg("1 year"));
  return resolve(
    msg`${plural(
      { count: duration },
      {
        one: part`${{ count: duration }} day`,
        other: part`${{ count: duration }} days`,
      },
    )}`,
  );
}

export function formatGuestLinkDeadline(expiresAt: string, locale: string | undefined): string {
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(Date.parse(expiresAt));
}
