import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useEffect, useSyncExternalStore } from "react";

import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { fileEditDraftStore, hydrateFileEditDrafts } from "./file-edit-draft-store";
import { basename } from "./filePath";

export function useWorkspaceFileDraftsMenu(
  environmentId: EnvironmentId | null,
  cwd: string | null,
  enabled: boolean,
  open: (path: string) => void,
): AppBarMenu | undefined {
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The file tree can restore drafts without an open viewer.
  useEffect(() => {
    if (enabled) void hydrateFileEditDrafts();
  }, [enabled]);
  useSyncExternalStore(fileEditDraftStore.subscribe, () =>
    enabled && environmentId !== null && cwd !== null
      ? JSON.stringify(fileEditDraftStore.paths(environmentId, cwd))
      : "[]",
  );
  const paths =
    enabled && environmentId !== null && cwd !== null
      ? fileEditDraftStore.paths(environmentId, cwd)
      : [];
  if (paths.length === 0) return undefined;
  return {
    title: gt`File drafts`,
    icon: "square.and.pencil",
    items: paths.map((path) => ({
      id: path,
      title: basename(path),
      subtitle: path,
      onPress: () => open(path),
    })),
  };
}
