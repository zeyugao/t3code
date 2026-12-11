import { describe, expect, it } from "vite-plus/test";

import {
  buildConnectAuthorizeRequestUrl,
  connectAuthorizeRedirectUri,
  connectLoopbackRedirectUri,
  readConnectAuthorizationCallback,
  readConnectAuthorizeRequest,
} from "./connectAuth.ts";

describe("connectAuth", () => {
  it("allows only registered mobile callback targets on the hosted sign-in page", () => {
    const target = { mobileScheme: "t3code" } as const;
    const url = new URL(
      buildConnectAuthorizeRequestUrl({
        hostedAppUrl: "https://app.t3.codes",
        state: "state",
        challenge: "challenge",
        ...target,
      }),
    );
    const request = readConnectAuthorizeRequest(url);
    expect(request).toEqual({ state: "state", challenge: "challenge", ...target });
    expect(connectAuthorizeRedirectUri(request!)).toBe("t3code://oauth/callback");
    url.hash += "&port=34338";
    expect(readConnectAuthorizeRequest(url)).toBeNull();
    url.hash = "state=state&challenge=challenge&mobile=https://unknown.example";
    expect(readConnectAuthorizeRequest(url)).toBeNull();
  });

  it("accepts a code only on the exact callback with one matching state", () => {
    const redirect = "t3code://oauth/callback";
    const query = "?state=expected&code=auth-code";
    expect(readConnectAuthorizationCallback(`${redirect}${query}`, redirect, "expected")).toEqual({
      type: "code",
      code: "auth-code",
    });
    for (const invalid of [
      `t3code-dev://oauth/callback${query}`,
      `t3code://evil/callback${query}`,
      `${redirect}/other${query}`,
      `${redirect}${query}&state=expected`,
      `${redirect}${query}&code=other`,
      `${redirect}?state=wrong&code=auth-code`,
    ]) {
      expect(readConnectAuthorizationCallback(invalid, redirect, "expected")).toBeNull();
    }
  });

  it("round-trips state, challenge, and loopback port through the authorize URL fragment", () => {
    const url = buildConnectAuthorizeRequestUrl({
      hostedAppUrl: "https://app.t3.codes",
      state: "q7mK9xV2pL4nR8sT6wYzAQ",
      challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      loopbackPort: 34338,
    });
    const parsed = new URL(url);

    expect(parsed.origin).toBe("https://app.t3.codes");
    expect(parsed.pathname).toBe("/connect");
    expect(parsed.search).toBe("");
    expect(readConnectAuthorizeRequest(parsed)).toEqual({
      state: "q7mK9xV2pL4nR8sT6wYzAQ",
      challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
      loopbackPort: 34338,
    });
    expect(connectLoopbackRedirectUri(34338)).toBe("http://127.0.0.1:34338/callback");
  });

  it("rejects authorize requests missing state, challenge, or port", () => {
    expect(readConnectAuthorizeRequest(new URL("https://app.t3.codes/connect"))).toBeNull();
    expect(
      readConnectAuthorizeRequest(new URL("https://app.t3.codes/connect#state=abc&port=34338")),
    ).toBeNull();
    expect(
      readConnectAuthorizeRequest(new URL("https://app.t3.codes/connect#challenge=abc&port=34338")),
    ).toBeNull();
    expect(
      readConnectAuthorizeRequest(new URL("https://app.t3.codes/connect#state=abc&challenge=abc")),
    ).toBeNull();
  });

  it("rejects authorize requests whose loopback port is corrupted", () => {
    for (const port of ["", "abc", "-1", "0", "65536", "34338x", "34 38"]) {
      const url = new URL(
        `https://app.t3.codes/connect#state=state-1&challenge=challenge-1&port=${encodeURIComponent(port)}`,
      );
      expect(readConnectAuthorizeRequest(url), port).toBeNull();
    }
  });
});
