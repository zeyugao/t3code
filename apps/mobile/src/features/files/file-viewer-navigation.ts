import { CommonActions, StackActions, type NavigationState } from "@react-navigation/native";

import { fileRoutePathSegments } from "./filePath";
import { openFile, type FileViewMode, type OpenFiles } from "./file-viewer-state";

export function focusFileTab(
  files: OpenFiles,
  path: string,
  historical: boolean,
  mode?: FileViewMode,
) {
  const exists = files.tabs.some((tab) => tab.path === path);
  if (historical && !exists) return null;
  const focused = openFile(files, path);
  return exists || mode === undefined
    ? focused
    : { ...focused, tabs: focused.tabs.map((tab) => (tab.path === path ? { ...tab, mode } : tab)) };
}

export function documentLinkDrillsIn(path: string, knownKind: string | undefined) {
  return knownKind === undefined ? /[\\/]$/.test(path) : knownKind === "directory";
}

export type FileViewerRoute = "ThreadFile" | "NewTaskFile";

type FileViewerEntry = {
  readonly environmentId: string;
  readonly threadId?: string;
  readonly path: string[];
  readonly line?: string;
  readonly lineRequest?: string;
  readonly fileOpened?: true;
  readonly cwd?: string;
  readonly projectName?: string;
  readonly composerDraftKey?: string;
};

export type FileViewerRouteParams = FileViewerEntry & {
  readonly documentLinkOrigin?: FileViewerEntry;
};

export function settleDocumentLink(
  state: NavigationState | undefined,
  request: FileViewerEntry,
  directory: boolean,
) {
  const route = state?.routes[state.index];
  const params = route?.params as FileViewerRouteParams | undefined;
  if (!state || !route || params?.documentLinkOrigin !== request) return;
  if (!directory) {
    return {
      ...CommonActions.setParams({ documentLinkOrigin: undefined, fileOpened: true }),
      source: route.key,
      target: state.key,
    };
  }

  // Keep the original viewer key and add a page only once the target is a directory.
  const { documentLinkOrigin: origin, ...destination } = params;
  return {
    ...CommonActions.reset({
      ...state,
      index: state.index + 1,
      routes: [
        ...state.routes.slice(0, state.index),
        { ...route, params: origin },
        { name: route.name, params: destination },
        ...state.routes.slice(state.index + 1),
      ],
    }),
    target: state.key,
  };
}

export function fileViewerDestination(input: {
  readonly environmentId: string;
  readonly threadId: string | null;
  readonly cwd: string;
  readonly projectName: string;
  readonly composerDraftKey?: string;
  readonly path: string;
  readonly line?: number;
  readonly lineRequest?: string;
  readonly drill?: boolean;
  readonly documentLinkOrigin?: FileViewerEntry;
}) {
  const name: FileViewerRoute = input.threadId === null ? "NewTaskFile" : "ThreadFile";
  const params = {
    environmentId: input.environmentId,
    ...(input.threadId === null
      ? {
          cwd: input.cwd,
          projectName: input.projectName,
          ...(input.composerDraftKey === undefined
            ? {}
            : { composerDraftKey: input.composerDraftKey }),
        }
      : { threadId: input.threadId }),
    path: fileRoutePathSegments(input.path),
    ...(input.line === undefined ? {} : { line: String(input.line) }),
    ...(input.lineRequest === undefined ? {} : { lineRequest: input.lineRequest }),
    ...(input.documentLinkOrigin === undefined
      ? {}
      : { documentLinkOrigin: input.documentLinkOrigin }),
  };
  return input.drill ? StackActions.push(name, params) : CommonActions.navigate(name, params);
}
