// oxlint-disable effecttsgo/node-builtin-import -- Pi's transport is a local Node TCP connection.
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";

import {
  decodePiBashEvent,
  PI_BASH_ENDPOINT,
  PI_BASH_LOG_ROOT,
  PI_BASH_MAX_FRAME,
  PI_BASH_TOKEN,
  type PiBashCommand,
  type PiBashEvent,
  type PiBashResponse,
} from "./backgroundBash/protocol.ts";

type Event =
  | Exclude<PiBashEvent, { type: "hello" } | PiBashResponse>
  | { type: "session"; sessionId: string }
  | { type: "wait-confirmed"; confirm: () => void };
class PiBashHostError extends Schema.TaggedError<PiBashHostError>()("PiBashHostError", {
  message: Schema.String,
}) {}

function encodePiFrame(value: object) {
  return JSON.stringify(value) + "\n";
}

type Peer = { readonly socket: NodeNet.Socket; readonly sessionId: string };

export const openPiBashHost = Effect.fn("openPiBashHost")(function* (logRoot: string) {
  const events = yield* Queue.unbounded<Event>();
  const token = NodeCrypto.randomBytes(32);
  const peers = new Set<NodeNet.Socket>();
  let peer: Peer | undefined;
  let nextRequest = 0;
  const requests = new Map<string, (response: PiBashResponse) => void>();
  const failRequests = () => {
    for (const [requestId, respond] of requests) {
      respond({ type: "response", requestId, ok: false, error: "Pi session disconnected." });
    }
  };
  const server = NodeNet.createServer((socket) => {
    // The child can reconnect once when Pi reloads its extensions.
    if (peers.size >= 3) return socket.destroy();
    peers.add(socket);
    socket.setTimeout(3000, () => socket.destroy());
    let receiving = "";
    let authenticated = false;
    socket.on("error", () => socket.destroy());
    socket.on("close", () => {
      peers.delete(socket);
      if (peer?.socket !== socket) return;
      peer = undefined;
      failRequests();
    });
    socket.setEncoding("utf8").on("data", (chunk: string) => {
      receiving += chunk;
      let end = receiving.indexOf("\n");
      while (end >= 0) {
        if (end > PI_BASH_MAX_FRAME) return socket.destroy();
        const line = receiving.slice(0, end);
        receiving = receiving.slice(end + 1);
        end = receiving.indexOf("\n");
        let event: PiBashEvent | undefined;
        try {
          event = decodePiBashEvent(JSON.parse(line));
        } catch {
          /* refuse malformed frames */
        }
        if (event === undefined) return socket.destroy();
        if (!authenticated) {
          if (
            event.type !== "hello" ||
            !/^[a-f0-9]{64}$/.test(event.token) ||
            !NodeCrypto.timingSafeEqual(token, Buffer.from(event.token, "hex"))
          )
            return socket.destroy();
          if (peer) {
            failRequests();
            peer.socket.destroy();
          }
          peer = { socket, sessionId: event.sessionId };
          authenticated = true;
          socket.setTimeout(0);
          Queue.offerUnsafe(events, { type: "session", sessionId: event.sessionId });
          continue;
        }
        if (peer?.socket !== socket || event.type === "hello") return socket.destroy();
        if (event.type === "response") requests.get(event.requestId)?.(event);
        else Queue.offerUnsafe(events, event);
      }
      if (receiving.length > PI_BASH_MAX_FRAME) socket.destroy();
    });
  });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const socket of peers) socket.destroy();
      server.close();
    }),
  );
  const port = yield* Effect.tryPromise({
    try: () =>
      new Promise<number>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          if (address && typeof address === "object") resolve(address.port);
          else reject(new Error("Pi task connection has no address."));
        });
      }),
    catch: () => new PiBashHostError({ message: "Could not open the Pi task connection." }),
  });
  const request = (command: PiBashCommand) =>
    Effect.callback<PiBashResponse, PiBashHostError>((resume) => {
      const target = peer;
      if (!target)
        return resume(
          Effect.fail(new PiBashHostError({ message: "Pi task controls are disconnected." })),
        );
      const requestId = String(++nextRequest);
      requests.set(requestId, (response) => {
        requests.delete(requestId);
        // A successful wait must take effect in the roster before the model can end its turn.
        const confirm = () => resume(Effect.succeed(response));
        if (command.type === "await" && response.ok) {
          Queue.offerUnsafe(events, { type: "wait-confirmed", confirm });
        } else {
          confirm();
        }
      });
      target.socket.write(encodePiFrame({ ...command, requestId, sessionId: target.sessionId }));
      return Effect.sync(() => {
        requests.delete(requestId);
      });
    }).pipe(
      Effect.timeoutOrElse({
        duration: "12 seconds",
        orElse: () =>
          Effect.fail(new PiBashHostError({ message: "Pi did not confirm the task operation." })),
      }),
      Effect.flatMap((response) =>
        response.ok
          ? Effect.succeed(response.page)
          : Effect.fail(new PiBashHostError({ message: response.error })),
      ),
    );
  return {
    events,
    request,
    environment: {
      [PI_BASH_ENDPOINT]: String(port),
      [PI_BASH_TOKEN]: token.toString("hex"),
      [PI_BASH_LOG_ROOT]: logRoot,
    },
  };
});
