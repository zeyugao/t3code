import { DEFAULT_HOSTED_APP_URL } from "@t3tools/shared/connectAuth";
import { afterEach, expect, it, vi } from "vite-plus/test";

import appleAppSiteAssociation from "../web/public/.well-known/apple-app-site-association.json";
import assetLinks from "../web/public/.well-known/assetlinks.json";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_OVERKITE_TESTFLIGHT: process.env.T3CODE_OVERKITE_TESTFLIGHT,
    OVERKITE_EXPO_OWNER: process.env.OVERKITE_EXPO_OWNER,
    OVERKITE_EXPO_PROJECT_ID: process.env.OVERKITE_EXPO_PROJECT_ID,
    EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY: process.env.EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY,
  }),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.t3tools.t3code"],
  ["development", "com.t3tools.t3code.dev"],
  ["preview", "com.t3tools.t3code.preview"],
  ["production", "com.t3tools.t3code"],
])("keeps the iOS and Android identifiers for APP_VARIANT=%j", async (value, identifier) => {
  const config = await loadConfig(value);
  expect(config.ios?.bundleIdentifier).toBe(identifier);
  expect(config.android?.package).toBe(identifier);
  // Copied thread links open this app only while app.t3.codes lists it.
  const host = new URL(DEFAULT_HOSTED_APP_URL).host;
  expect(config.ios?.associatedDomains).toContain(`applinks:${host}`);
  expect(appleAppSiteAssociation.applinks.details[0]?.appIDs).toContain(
    `${config.ios?.appleTeamId}.${identifier}`,
  );
  expect(config.android?.intentFilters?.[0]?.data).toEqual([
    { scheme: "https", host, pathPrefix: "/threads/" },
  ]);
  expect(assetLinks.map((link) => link.target.package_name)).toContain(identifier);
});

it("builds Overkite TestFlight under its own signing and Expo identities", async () => {
  vi.stubEnv("T3CODE_OVERKITE_TESTFLIGHT", "1");
  vi.stubEnv("OVERKITE_EXPO_OWNER", "fork-owner");
  vi.stubEnv("OVERKITE_EXPO_PROJECT_ID", "36b69791-e4ef-4ca5-bbea-c0a463456fea");
  vi.stubEnv("EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY", `pk_live_${btoa("clerk.example.com$")}`);
  const config = await loadConfig("production");

  expect(config.ios).toMatchObject({
    appleTeamId: "ZB269V8J92",
    bundleIdentifier: "me.elsanna.t3code",
    entitlements: { "keychain-access-groups": ["$(AppIdentifierPrefix)me.elsanna.t3code"] },
    associatedDomains: ["applinks:clerk.example.com", "webcredentials:clerk.example.com"],
  });
  expect(config.platforms).toEqual(["ios"]);
  expect(config.owner).toBe("fork-owner");
  expect(config.extra?.eas.projectId).toBe("36b69791-e4ef-4ca5-bbea-c0a463456fea");
  expect(config.updates).toEqual({ enabled: false });
});
