import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  createNativeCloudOAuth,
  resolveNativeCloudOAuthConfig,
} from "@t3tools/client-runtime/relay";
import { DesktopCloudOAuthAction, DesktopCloudOAuthResult } from "@t3tools/contracts/ipc";
import {
  CONNECT_LOOPBACK_PORT,
  DEFAULT_HOSTED_APP_URL,
  makeConnectPkceRequest,
} from "@t3tools/shared/connectAuth";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import { receiveConnectAuthCallback } from "../../app/ConnectAuthCallback.ts";
import { isNightlyDesktopVersion } from "../../updates/updateChannels.ts";
import * as ElectronSafeStorage from "../../electron/ElectronSafeStorage.ts";
import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import {
  CLOUD_OAUTH_AVAILABLE_CHANNEL,
  CLOUD_OAUTH_CHANNEL,
  CLOUD_OAUTH_STATE_CHANNEL,
} from "../channels.ts";

declare const __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__: string;
declare const __T3CODE_BUILD_CLERK_CLI_OAUTH_CLIENT_ID__: string;
declare const __T3CODE_BUILD_HOSTED_APP_URL__: string;

class DesktopCloudOAuthError extends Schema.TaggedError<DesktopCloudOAuthError>()(
  "DesktopCloudOAuthError",
  {},
) {
  override get message() {
    return "Could not complete T3 Connect authorization.";
  }
}

export const installCloudOAuth = Effect.fn("desktop.ipc.installCloudOAuth")(function* () {
  const config = resolveNativeCloudOAuthConfig(
    typeof __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__ === "undefined"
      ? null
      : __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__,
    typeof __T3CODE_BUILD_CLERK_CLI_OAUTH_CLIENT_ID__ === "undefined"
      ? null
      : __T3CODE_BUILD_CLERK_CLI_OAUTH_CLIENT_ID__,
  );
  if (!config) return;
  const ipc = yield* DesktopIpc.DesktopIpc;
  const windows = yield* ElectronWindow.ElectronWindow;
  const shell = yield* ElectronShell.ElectronShell;
  const storage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir, isDevelopment, appVersion } = yield* DesktopEnvironment.DesktopEnvironment;
  const context = yield* Effect.context();
  const runPromise = Effect.runPromiseWith(context);
  const runSync = Effect.runSyncWith(context);
  const file = path.join(stateDir, "connect-oauth.bin");

  const canEncrypt = Effect.gen(function* () {
    const available = yield* storage.isEncryptionAvailable.pipe(Effect.orElseSucceed(() => false));
    const backend = yield* storage.selectedStorageBackend;
    return available && Option.getOrUndefined(backend) !== "basic_text";
  });
  const ensureEncryption = canEncrypt.pipe(
    Effect.flatMap((available) =>
      available ? Effect.void : Effect.fail(new DesktopCloudOAuthError()),
    ),
  );
  yield* ipc.handleSync(
    DesktopIpc.makeSyncIpcMethod({
      channel: CLOUD_OAUTH_AVAILABLE_CHANNEL,
      result: Schema.Boolean,
      handler: () => canEncrypt,
    }),
  );

  const account = createNativeCloudOAuth({
    ...config,
    codeFlow: {
      hostedAppUrl:
        (typeof __T3CODE_BUILD_HOSTED_APP_URL__ === "undefined"
          ? ""
          : __T3CODE_BUILD_HOSTED_APP_URL__) || DEFAULT_HOSTED_APP_URL,
      target: { loopbackPort: CONNECT_LOOPBACK_PORT },
      makePkce: () => runPromise(makeConnectPkceRequest().pipe(Effect.provide(NodeCrypto.layer))),
      authorize: (input) =>
        receiveConnectAuthCallback(
          input,
          (url) => runPromise(shell.openExternal(url)),
          isDevelopment ? "dev" : isNightlyDesktopVersion(appVersion) ? "nightly" : "latest",
        ),
    },
    read: () =>
      runPromise(
        Effect.gen(function* () {
          if (!(yield* fs.exists(file))) return null;
          yield* ensureEncryption;
          return yield* storage.decryptString(yield* fs.readFile(file));
        }),
      ),
    write: (value) =>
      runPromise(
        Effect.gen(function* () {
          if (value === null) {
            yield* fs.remove(file, { force: true });
            return;
          }
          yield* ensureEncryption;
          const encrypted = yield* storage.encryptString(value);
          yield* fs.makeDirectory(stateDir, { recursive: true });
          const temporaryFile = file + ".tmp";
          yield* fs.writeFile(temporaryFile, encrypted, { mode: 0o600 });
          yield* fs.rename(temporaryFile, file);
        }),
      ),
  });

  const unsubscribe = account.subscribe(() => {
    const snapshot = account.getSnapshot();
    // The prompt and profile are for the trusted main window only.
    runSync(
      windows.main.pipe(
        Effect.map((main) => {
          if (Option.isSome(main) && !main.value.webContents.isDestroyed()) {
            try {
              main.value.webContents.send(CLOUD_OAUTH_STATE_CHANNEL, snapshot);
            } catch {
              // The renderer can close between the check and the send.
            }
          }
        }),
      ),
    );
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unsubscribe();
      account.cancelSignIn();
    }),
  );

  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: CLOUD_OAUTH_CHANNEL,
      payload: DesktopCloudOAuthAction,
      result: DesktopCloudOAuthResult,
      handler: (action) =>
        Effect.tryPromise({
          try: async () => {
            if (action === "readToken") {
              const token = await account.readToken();
              return { state: account.getSnapshot(), token };
            }
            if (action === "signIn" || action === "signInWithCode") {
              const showDeviceCode = ({ url }: { readonly url: string }) => {
                void runPromise(shell.openExternal(url)).catch(() => false);
              };
              if (action === "signInWithCode") await account.signInWithCode(showDeviceCode);
              else await account.signIn(showDeviceCode);
              if (account.getSnapshot().account) {
                await runPromise(
                  Effect.gen(function* () {
                    const main = yield* windows.main;
                    if (Option.isSome(main)) yield* windows.reveal(main.value);
                  }),
                ).catch(() => undefined);
              }
            } else {
              await account[action]();
            }
            return { state: account.getSnapshot() };
          },
          catch: () => new DesktopCloudOAuthError(),
        }),
    }),
  );
});
