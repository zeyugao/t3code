import { describe, expect, it } from "vite-plus/test";

import {
  managedEndpointHostname,
  isManagedEndpointHostname,
  resolveProdTunnelDomain,
} from "./deploymentConfig.ts";

describe("managed endpoint names", () => {
  it("uses a nested production tunnel domain without changing the DNS zone", () => {
    const zone = "elsanna.me";
    const baseDomain = resolveProdTunnelDomain(zone, " T3.Elsanna.me. ");
    expect(managedEndpointHostname("prod", baseDomain ?? zone, "a".repeat(64))).toBe(
      "prod-aaaaaaaaaaaaaaaa.t3.elsanna.me",
    );
    expect(resolveProdTunnelDomain(zone, "")).toBeUndefined();
    expect(() => resolveProdTunnelDomain(zone, "t3.elsanna.me.example.net")).toThrow();
    expect(() => resolveProdTunnelDomain(zone, "*.elsanna.me")).toThrow();
  });

  it("rejects hostnames outside the relay zone", () => {
    expect(isManagedEndpointHostname("internal.example.net", "example.com")).toBe(false);
    expect(isManagedEndpointHostname("example.com.attacker.test", "example.com")).toBe(false);
    expect(isManagedEndpointHostname("dev-julius.example.com.", "example.com")).toBe(false);
  });
});
