import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { fileEditDraftPersistence } from "../../persistence/file-edit-draft-persistence";
import { createFileEditDraftStore, type FileEditTarget, fileEditKey } from "./file-edit-draft";

export const fileEditDraftStore = createFileEditDraftStore(fileEditDraftPersistence);
let listening = false;

export function hydrateFileEditDrafts() {
  if (!listening) {
    listening = true;
    AppState.addEventListener("change", (status) => {
      if (status !== "active") void fileEditDraftStore.flush();
    });
  }
  return fileEditDraftStore.hydrate();
}

export function useFileEditDraftIndex(target: FileEditTarget | null) {
  const enabled = target !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hydrate the app-private draft store only when a workspace file uses it.
  useEffect(() => {
    if (enabled) void hydrateFileEditDrafts();
  }, [enabled]);
  const key = target === null ? null : fileEditKey(target);
  return {
    status: useSyncExternalStore(fileEditDraftStore.subscribe, fileEditDraftStore.status),
    dirty: useSyncExternalStore(
      fileEditDraftStore.subscribe,
      () => fileEditDraftStore.get(key) !== undefined,
    ),
    count: useSyncExternalStore(fileEditDraftStore.subscribe, () => fileEditDraftStore.count()),
  };
}
