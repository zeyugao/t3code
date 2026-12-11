import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { createNativeCloudOAuth } from "./nativeCloudOAuth.ts";

const issuer = "https://clerk.example.test";
const clientId = "client_test";
const account = { sub: "user_test", email: "user@example.test" };

function setup(saved: string | null = null) {
  let persisted = saved;
  const request = vi.fn<typeof fetch>();
  const write = vi.fn(async (value: string | null) => {
    persisted = value;
  });
  const options = { issuer, clientId, fetch: request, read: async () => persisted, write };
  return { oauth: createNativeCloudOAuth(options), options, request, write };
}

const expiredCredential = () =>
  JSON.stringify({
    issuer,
    clientId,
    account,
    accessToken: "expired",
    refreshToken: "refresh",
    expiresAt: 0,
  });

const token = (access_token: string, refresh_token: string) =>
  Response.json({ access_token, refresh_token, expires_in: 3600 });

afterEach(() => vi.useRealTimers());

describe("native T3 Connect OAuth", () => {
  it("waits for device approval, then saves credentials that survive a client restart", async () => {
    vi.useFakeTimers();
    const { oauth, options, request } = setup();
    request
      .mockResolvedValueOnce(
        Response.json({
          device_code: "private-device-code",
          user_code: "ABC-DEF",
          verification_uri: "https://accounts.example.test/device",
          verification_uri_complete: "https://accounts.example.test/device?user_code=ABC-DEF",
          expires_in: 600,
          interval: 5,
        }),
      )
      .mockResolvedValueOnce(Response.json({ error: "authorization_pending" }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ error: "slow_down" }, { status: 400 }))
      .mockResolvedValueOnce(token("access", "refresh"))
      .mockResolvedValueOnce(Response.json(account));
    const openBrowser = vi.fn();
    const signingIn = oauth.signIn(openBrowser);
    const repeatedSignIn = oauth.signIn(openBrowser);
    expect(repeatedSignIn).toBe(signingIn);
    await vi.advanceTimersByTimeAsync(0);
    expect(openBrowser).toHaveBeenCalledExactlyOnceWith(
      oauth.getSnapshot().prompt,
      expect.any(Function),
    );
    expect(oauth.getSnapshot().prompt?.code).toBe("ABC-DEF");
    expect(oauth.getSnapshot().account).toBeNull();
    await vi.advanceTimersByTimeAsync(19_999);
    expect(request).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    await signingIn;
    expect(oauth.getSnapshot().account).toEqual(account);
    const restarted = createNativeCloudOAuth(options);
    expect(await restarted.readToken()).toBe("access");
    expect(request).toHaveBeenCalledTimes(5);
  });

  it.each([false, true])(
    "checks once after browser dismissal (authorized: %s)",
    async (authorized) => {
      vi.useFakeTimers();
      const { oauth, request } = setup();
      request.mockResolvedValueOnce(
        Response.json({
          device_code: "private",
          user_code: "ABC-DEF",
          verification_uri: "https://accounts.example.test/device",
          expires_in: 600,
          interval: 5,
        }),
      );
      request.mockResolvedValueOnce(
        authorized
          ? token("access", "refresh")
          : Response.json({ error: "authorization_pending" }, { status: 400 }),
      );
      if (authorized) request.mockResolvedValueOnce(Response.json(account));
      const signIn = oauth.signIn((_prompt, finish) => finish());
      await vi.advanceTimersByTimeAsync(5_000);
      await signIn;
      expect(request).toHaveBeenCalledTimes(authorized ? 3 : 2);
      expect(oauth.getSnapshot()).toMatchObject({
        signingIn: false,
        prompt: null,
        account: authorized ? account : null,
      });
    },
  );

  it("retains an approved grant if the final poll has a transient failure", async () => {
    vi.useFakeTimers();
    const { oauth, request } = setup();
    request
      .mockResolvedValueOnce(
        Response.json({
          device_code: "private",
          user_code: "ABC-DEF",
          verification_uri: "https://accounts.example.test/device",
          expires_in: 600,
          interval: 5,
        }),
      )
      .mockResolvedValueOnce(Response.json({}, { status: 503 }))
      .mockResolvedValueOnce(token("access", "refresh"))
      .mockResolvedValueOnce(Response.json(account));
    const signIn = oauth.signIn((_prompt, finish) => finish());
    await vi.advanceTimersByTimeAsync(5_000);
    expect(oauth.getSnapshot()).toMatchObject({ signingIn: true, checkingAuthorization: true });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(request).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await signIn;
    expect(oauth.getSnapshot()).toMatchObject({ checkingAuthorization: false, account });
  });

  it("can replace an unreadable credential after an explicit sign-in", async () => {
    vi.useFakeTimers();
    const { oauth, options, request } = setup("unreadable credential");
    await expect(oauth.restore()).rejects.toThrow("Could not read");
    expect(oauth.getSnapshot()).toMatchObject({ loaded: false, restoreFailed: true });
    request
      .mockResolvedValueOnce(
        Response.json({
          device_code: "private",
          user_code: "ABC-DEF",
          verification_uri: "https://accounts.example.test/device",
          expires_in: 600,
          interval: 1,
        }),
      )
      .mockResolvedValueOnce(token("access", "refresh"))
      .mockResolvedValueOnce(Response.json(account));
    const signingIn = oauth.signIn();
    await vi.advanceTimersByTimeAsync(1000);
    await signingIn;
    expect(oauth.getSnapshot()).toMatchObject({ loaded: true, restoreFailed: false, account });
    expect(await createNativeCloudOAuth(options).readToken()).toBe("access");
  });

  it("refreshes once for concurrent readers and stores the rotated refresh token", async () => {
    const { oauth, request, options } = setup(expiredCredential());
    request.mockResolvedValueOnce(token("new-access", "rotated"));
    expect(await Promise.all([oauth.readToken(), oauth.readToken()])).toEqual([
      "new-access",
      "new-access",
    ]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(new URLSearchParams(String(request.mock.calls[0]?.[1]?.body)).get("refresh_token")).toBe(
      "refresh",
    );
    expect(await options.read()).toContain('"refreshToken":"rotated"');
  });

  it("retains the rotated token when persistence fails temporarily", async () => {
    const { oauth, request, options, write } = setup(expiredCredential());
    request.mockResolvedValueOnce(token("new-access", "rotated"));
    write.mockRejectedValueOnce(new Error("Keychain locked"));
    expect(await oauth.readToken()).toBe("new-access");
    expect(await oauth.readToken()).toBe("new-access");
    expect(request).toHaveBeenCalledTimes(1);
    expect(await options.read()).toContain('"refreshToken":"rotated"');
  });

  it("stays signed in through a temporary failure and signs out on an invalid grant", async () => {
    const { oauth, request, options } = setup(expiredCredential());
    request
      .mockRejectedValueOnce(new TypeError("Network unavailable"))
      .mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }));
    await expect(oauth.readToken()).rejects.toThrow("Could not refresh");
    expect(oauth.getSnapshot().account).toEqual(account);
    expect(await oauth.readToken()).toBeNull();
    expect(oauth.getSnapshot().account).toBeNull();
    expect(await options.read()).toBeNull();
  });

  it("signs out during a refresh without returning the token or leaving it on disk", async () => {
    const { oauth, request, options } = setup(expiredCredential());
    const refresh = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    request
      .mockImplementationOnce(() => {
        started.resolve();
        return refresh.promise;
      })
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const read = oauth.readToken();
    await started.promise;
    const signOut = oauth.signOut();
    refresh.resolve(token("new-access", "rotated"));
    expect(await read).toBeNull();
    await signOut;
    expect(oauth.getSnapshot().account).toBeNull();
    expect(await options.read()).toBeNull();
    expect(new URLSearchParams(String(request.mock.calls[1]?.[1]?.body)).get("token")).toBe(
      "rotated",
    );
  });
});
