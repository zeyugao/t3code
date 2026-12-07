import { mSource } from "gt-i18n";
import { describe, expect, it } from "vite-plus/test";

import { canShareWithGuest, formatGuestLinkRemaining } from "./guestShare.ts";

describe("canShareWithGuest", () => {
  it("requires permission and the beta, and respects the environment's Connect policy", () => {
    const enabled = { settings: { guestSharingEnabled: true } };
    expect(canShareWithGuest(true, enabled)).toBe(true);
    expect(canShareWithGuest(false, enabled)).toBe(false);
    expect(canShareWithGuest(true, undefined)).toBe(false);
    expect(canShareWithGuest(true, { settings: { guestSharingEnabled: false } })).toBe(false);
    expect(
      canShareWithGuest(true, {
        ...enabled,
        managedPolicy: {
          organization: "Example",
          lockedSettings: [],
          limits: { connect: false },
        },
      }),
    ).toBe(false);
    expect(
      canShareWithGuest(true, {
        ...enabled,
        managedPolicy: { organization: "Example", lockedSettings: [] },
      }),
    ).toBe(true);
  });
});

describe("formatGuestLinkRemaining", () => {
  const now = Date.parse("2026-10-23T10:00:00.000Z");

  it("shows the next unit of time when a link is close to expiring", () => {
    expect(formatGuestLinkRemaining("2026-10-25T09:00:00.000Z", now, "en-US", mSource)).toBe(
      "1 day 23 hours left",
    );
    expect(formatGuestLinkRemaining("2026-10-23T11:05:00.000Z", now, "en-US", mSource)).toBe(
      "1 hour 5 minutes left",
    );
    expect(formatGuestLinkRemaining("2026-10-23T10:00:30.000Z", now, "en-US", mSource)).toBe(
      "Less than a minute left",
    );
  });

  it("reads a passed deadline and a link without one", () => {
    expect(formatGuestLinkRemaining("2026-10-23T09:59:00.000Z", now, "en-US", mSource)).toBe(
      "Expired",
    );
    expect(formatGuestLinkRemaining("9999-12-31T23:59:59.000Z", now, "en-US", mSource)).toBe(
      "Never expires",
    );
  });
});
