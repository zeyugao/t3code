import {
  type GuestShareDuration,
  GuestShareExtendError,
  guestShareExpirationTime,
  type ThreadGuestShare,
} from "@t3tools/contracts/guestShare";
import { managedCapabilityDenial } from "@t3tools/contracts/managedPolicy";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import type { ServerConfig } from "@t3tools/contracts/server";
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

export function formatGuestCount(count: number, resolve: M): string {
  return resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ count }} guest`,
        other: part`${{ count }} guests`,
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

/** The exact expiry, or the wording for a link that has none. */
export function formatGuestLinkExpiry(
  expiresAt: string,
  locale: string | undefined,
  resolve: M,
): string {
  if (guestShareExpirationTime(expiresAt) === null) return resolve(msg("Never expires"));
  return formatGuestLinkDeadline(expiresAt, locale);
}

/**
 * Time left in its two largest units, so a link close to its deadline is not rounded down to a
 * whole unit ("1 day 23 hours left", not "1 day left").
 */
export function formatGuestLinkRemaining(
  expiresAt: string,
  nowMs: number,
  locale: string | undefined,
  resolve: M,
): string {
  const deadline = guestShareExpirationTime(expiresAt);
  if (deadline === null) return resolve(msg("Never expires"));
  const remainingMs = deadline - nowMs;
  if (remainingMs <= 0) return resolve(msg("Expired"));
  const minutes = Math.floor(remainingMs / 60_000);
  if (minutes === 0) return resolve(msg("Less than a minute left"));
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  // Units come from the catalogs and the list falls back to a space: Hermes has neither
  // Intl.NumberFormat's unit style nor Intl.ListFormat, and a missing constructor throws.
  const parts =
    days > 0
      ? [
          resolve(
            msg`${plural(
              { count: days },
              { one: part`${{ count: days }} day`, other: part`${{ count: days }} days` },
            )}`,
          ),
          ...(hours % 24 === 0
            ? []
            : [
                resolve(
                  msg`${plural(
                    { count: hours % 24 },
                    {
                      one: part`${{ count: hours % 24 }} hour`,
                      other: part`${{ count: hours % 24 }} hours`,
                    },
                  )}`,
                ),
              ]),
        ]
      : hours > 0
        ? [
            resolve(
              msg`${plural(
                { count: hours },
                { one: part`${{ count: hours }} hour`, other: part`${{ count: hours }} hours` },
              )}`,
            ),
            ...(minutes % 60 === 0
              ? []
              : [
                  resolve(
                    msg`${plural(
                      { count: minutes % 60 },
                      {
                        one: part`${{ count: minutes % 60 }} minute`,
                        other: part`${{ count: minutes % 60 }} minutes`,
                      },
                    )}`,
                  ),
                ]),
          ]
        : [
            resolve(
              msg`${plural(
                { count: minutes },
                {
                  one: part`${{ count: minutes }} minute`,
                  other: part`${{ count: minutes }} minutes`,
                },
              )}`,
            ),
          ];
  const duration =
    typeof Intl.ListFormat === "function"
      ? new Intl.ListFormat(locale, { style: "narrow", type: "unit" }).format(parts)
      : parts.join(" ");
  return resolve(msg`${{ duration }} left`);
}
