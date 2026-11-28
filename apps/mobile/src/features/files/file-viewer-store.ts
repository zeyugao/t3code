import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";

import { fileViewerPersistence } from "../../persistence/file-viewer-persistence";
import { closeFile, createFileViewerStore, type ViewerScope } from "./file-viewer-state";

export const fileViewerStore = createFileViewerStore(fileViewerPersistence);
let listening = false;

export function hydrateFileViewer() {
  if (!listening) {
    listening = true;
    AppState.addEventListener("change", (status) => {
      if (status !== "active") void fileViewerStore.flush();
    });
  }
  return fileViewerStore.hydrate();
}

export function useFileViewerReady(enabled = true) {
  const ready = useSyncExternalStore(fileViewerStore.subscribe, fileViewerStore.isReady);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the shared disk read without blocking file and directory requests
  useEffect(() => {
    if (enabled) void hydrateFileViewer();
  }, [enabled]);
  return ready;
}

export function useOpenFiles(scope: ViewerScope | null) {
  return useSyncExternalStore(fileViewerStore.subscribe, () => fileViewerStore.tabs(scope));
}

export function useActiveFilePath(scope: ViewerScope | null) {
  return useSyncExternalStore(
    fileViewerStore.subscribe,
    () => fileViewerStore.tabs(scope).activePath,
  );
}

export function useOpenFilePaths(scope: ViewerScope | null) {
  return useSyncExternalStore(fileViewerStore.subscribe, () => fileViewerStore.tabs(scope).recent);
}

export function closeFileTab(scope: ViewerScope | null, path: string) {
  fileViewerStore.updateTabs(scope, (files) => closeFile(files, path));
}

export function useTreeViewState(scope: ViewerScope | null) {
  return useSyncExternalStore(fileViewerStore.subscribe, () => fileViewerStore.tree(scope));
}
