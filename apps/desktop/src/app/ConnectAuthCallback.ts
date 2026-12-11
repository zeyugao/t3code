// oxlint-disable effecttsgo/node-builtin-import,effecttsgo/global-timers -- A short-lived HTTP listener receives the native OAuth callback.
import * as NodeHttp from "node:http";
import type { NativeCloudCodeFlow } from "@t3tools/client-runtime/relay";
import { readConnectAuthorizationCallback } from "@t3tools/shared/connectAuth";
import {
  renderLoopbackAuthorizationCompleteHtml,
  type LoopbackAuthorizationStage,
} from "@t3tools/shared/connectAuthHtml";

export async function receiveConnectAuthCallback(
  { url, redirectUri, state, signal, waiting }: Parameters<NativeCloudCodeFlow["authorize"]>[0],
  openBrowser: (url: string) => Promise<boolean>,
  stage: LoopbackAuthorizationStage,
): ReturnType<NativeCloudCodeFlow["authorize"]> {
  const redirect = new URL(redirectUri);
  const callback = Promise.withResolvers<string | null>();
  const cancelled = () => callback.resolve(null);
  const server = NodeHttp.createServer((request, response) => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    const callbackUrl = URL.parse(request.url ?? "/", redirectUri);
    if (
      request.method !== "GET" ||
      request.headers.host !== redirect.host ||
      !callbackUrl ||
      !readConnectAuthorizationCallback(callbackUrl.href, redirectUri, state)
    ) {
      response
        .writeHead(400, { "Content-Type": "text/plain; charset=utf-8" })
        .end("This response does not belong to the active T3 Connect sign-in.");
      return;
    }
    response
      .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
      .end(renderLoopbackAuthorizationCompleteHtml(stage));
    callback.resolve(callbackUrl.href);
  });

  signal.addEventListener("abort", cancelled, { once: true });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    if (signal.aborted) return { type: "cancelled" };
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(Number(redirect.port), "127.0.0.1", resolve);
      });
    } catch (cause) {
      if (cause && typeof cause === "object" && "code" in cause && cause.code === "EADDRINUSE") {
        return { type: "unavailable" };
      }
      throw cause;
    }
    if (signal.aborted) return { type: "cancelled" };
    timeout = setTimeout(() => callback.resolve(null), 300_000);
    waiting();
    // Keep the callback open so the waiting dialog can retry opening the browser.
    void openBrowser(url).catch(() => false);
    const result = await callback.promise;
    if (result !== null) return { type: "callback", url: result };
    if (signal.aborted) return { type: "cancelled" };
    throw new Error("T3 Connect authorization timed out.");
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", cancelled);
    server.close();
    server.closeIdleConnections();
  }
}
