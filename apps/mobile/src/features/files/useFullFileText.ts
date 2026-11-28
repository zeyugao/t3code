import type { AssetResource } from "@t3tools/contracts/assets";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useAtomValue } from "@effect/atom-react";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useMemo } from "react";

import { connectionAtomRuntime } from "../../connection/runtime";
import { useShownValue } from "../../lib/useShownValue";
import { useAssetUrlState } from "../../state/assets";

// Whole-file reads past this stay on the 1 MB RPC preview; a phone lays out every source row.
export const MOBILE_FULL_FILE_MAX_BYTES = 8 * 1024 * 1024;

/**
 * A refresh can keep the URL, so the key also carries the revision it downloads for. No idle TTL:
 * the revision cannot see a same-size edit, so a reopened file downloads its text again.
 */
const fullFileTextAtom = Atom.family((key: string) => {
  const [uri] = JSON.parse(key) as [string, string];
  return connectionAtomRuntime
    .atom(
      HttpClient.get(uri).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => {
          // The file can grow after the preview read; never buffer past the cap. React Native's
          // fetch buffers the whole body, so a response without a length is refused, not trusted.
          const length = Number(response.headers["content-length"] ?? Number.NaN);
          return Number.isFinite(length) && length <= MOBILE_FULL_FILE_MAX_BYTES
            ? response.text
            : Effect.succeed(null);
        }),
        Effect.provideService(FetchHttpClient.RequestInit, { cache: "no-store" }),
      ),
    )
    .pipe(Atom.withLabel(`full-file-text:${key}`));
});

const noFullFileTextAtom = Atom.make(AsyncResult.success(null));

/**
 * Downloads a file's full text past the 1 MB RPC preview. A new `revision` downloads it again.
 */
export function useFullFileText(input: {
  readonly environmentId: EnvironmentId | null;
  readonly threadId: ThreadId | null;
  readonly absolutePath: string | null;
  readonly cwd: string | null;
  readonly relativePath: string | null;
  readonly revision: string;
}) {
  const { threadId, absolutePath, cwd, relativePath } = input;
  // Workspace-file URLs serve only previewable types; an attachment download serves any file.
  const resource = useMemo<AssetResource | null>(
    () =>
      absolutePath === null
        ? null
        : threadId !== null
          ? { _tag: "media-file", threadId, path: absolutePath, disposition: "attachment" }
          : cwd !== null && relativePath !== null
            ? { _tag: "draft-workspace-file", cwd, path: relativePath, disposition: "attachment" }
            : null,
    [threadId, absolutePath, cwd, relativePath],
  );
  const assetUrl = useAssetUrlState(input.environmentId, resource, input.revision);
  const uri = resource !== null && assetUrl._tag === "Success" ? assetUrl.url : null;
  const result = useAtomValue(
    uri === null ? noFullFileTextAtom : fullFileTextAtom(JSON.stringify([uri, input.revision])),
  );
  const text = useShownValue(
    JSON.stringify([input.environmentId, resource, input.revision]),
    AsyncResult.isSuccess(result) ? result.value : null,
  );
  return {
    text,
    pending:
      resource !== null &&
      (assetUrl._tag === "Loading" ||
        (uri !== null && (AsyncResult.isInitial(result) || result.waiting))),
  };
}
