import { useGT } from "gt-react-native";

import { useAdaptiveWorkspaceLayout, useWorkspacePaneState } from "../adaptive-workspace-context";
import { useWorkspaceTabControls, useWorkspaceTabsSelector } from "./WorkspaceTabsContext";

/** Whether the list or a chat shows, with no page or file open from it. */
export function useComposeAllowed() {
  const route = useWorkspaceTabControls()?.composeRoute ?? "chat";
  const { inspectorClosed } = useWorkspacePaneState();
  // Closing a file's pane leaves its route on top, with only the chat showing.
  return route === "chat" || (route === "file" && inspectorClosed);
}

/** What the compose button starts on the selected tab; null where the tab has nothing to start. */
export function useWorkspaceCompose() {
  const gt = useGT();
  const workspace = useWorkspaceTabControls();
  const composeAllowed = useComposeAllowed();
  const threadsSelected = useWorkspaceTabsSelector((state) => state.selectedTab === "threads");
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  if (!workspace || !composeAllowed || workspace.settingsOpen || threadsSelected !== true)
    return null;
  return { label: gt`New chat`, onPress: startNewTask } as const;
}
