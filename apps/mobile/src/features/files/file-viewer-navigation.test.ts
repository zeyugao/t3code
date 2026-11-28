import { CommonActions, StackRouter } from "@react-navigation/native";
import { expect, it, vi } from "vite-plus/test";

import {
  selectWorkspaceDetail,
  workspaceDetailRouter,
} from "../layout/workspace/workspace-detail-selection";
import {
  documentLinkDrillsIn,
  fileViewerDestination,
  focusFileTab,
  hydrateForFocusedThread,
  settleDocumentLink,
  type FileViewerRouteParams,
} from "./file-viewer-navigation";
import { closeFile, closeOtherFiles, emptyOpenFiles, openFile } from "./file-viewer-state";

vi.mock("@react-navigation/native", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const requireFromNative = createRequire(require.resolve("@react-navigation/native/package.json"));
  const requireFromCore = createRequire(
    requireFromNative.resolve("@react-navigation/core/package.json"),
  );
  return requireFromCore("@react-navigation/routers") as typeof import("@react-navigation/native");
});

const viewerCases = [
  { viewer: "ThreadFile", parent: "Thread", threadId: "thread" },
  { viewer: "NewTaskFile", parent: "NewTaskFiles", threadId: null },
];

function viewerStack({ viewer, parent, threadId }: (typeof viewerCases)[number]) {
  const router = StackRouter({ initialRouteName: parent });
  const config = { routeNames: [parent, viewer], routeParamList: {}, routeGetIdList: {} };
  let state = router.getInitialState(config);
  const dispatch = (action: Parameters<typeof router.getStateForAction>[1]) => {
    const next = router.getStateForAction(state, action, config);
    if (!next) throw new Error(`Router rejected ${action.type}`);
    state = router.getRehydratedState(next, config);
  };
  const open = (
    path: string,
    options: Pick<
      Parameters<typeof fileViewerDestination>[0],
      "line" | "lineRequest" | "drill" | "documentLinkOrigin"
    > = {},
  ) =>
    dispatch(
      fileViewerDestination({
        environmentId: "env",
        threadId,
        cwd: "/repo",
        projectName: "Repo",
        path,
        ...options,
      }),
    );
  return { dispatch, open, getState: () => state };
}

it.each(viewerCases)(
  "switches $viewer files in place but keeps the parent for Back",
  (scenario) => {
    const { viewer, parent } = scenario;
    const { dispatch, open, getState } = viewerStack(scenario);

    open("foo.ts", { line: 42 });
    const key = getState().routes.at(-1)?.key;
    expect(getState().routes.at(-1)?.params).toMatchObject({ line: "42" });
    dispatch(CommonActions.setParams({ line: undefined }));
    open("foo.ts", { line: 42, lineRequest: "again" });
    expect(getState().routes.at(-1)).toMatchObject({
      key,
      params: { line: "42", lineRequest: "again" },
    });
    open("docs/README.md", { drill: documentLinkDrillsIn("docs/README.md", undefined) });
    expect(getState().routes).toHaveLength(2);
    expect(getState().routes.at(-1)).toMatchObject({
      key,
      name: viewer,
      params: { path: ["docs", "README.md"] },
    });
    open("foo.ts");
    expect(getState().routes.at(-1)?.params).not.toHaveProperty("line");
    const files = ["foo.ts", "docs/README.md", "foo.ts"].reduce(openFile, emptyOpenFiles);
    const next = closeFile(files, "foo.ts");
    open(next.activePath!);
    expect(getState().routes.at(-1)).toMatchObject({
      key,
      params: { path: ["docs", "README.md"] },
    });
    expect(closeFile(next, "docs/README.md").activePath).toBeNull();
    dispatch(CommonActions.goBack());
    expect(getState().routes.map(({ name }) => name)).toEqual([parent]);

    let directoryFiles = emptyOpenFiles;
    const resolveFocusedFile = () => {
      const params = getState().routes.at(-1)?.params as FileViewerRouteParams;
      const next = focusFileTab(directoryFiles, params.path.join("/"), params.fileOpened === true);
      if (next) {
        directoryFiles = next;
        dispatch(CommonActions.setParams({ fileOpened: true }));
      } else dispatch(CommonActions.goBack());
    };
    open("README.md");
    resolveFocusedFile();
    const readme = getState().routes.at(-1)?.key;
    open("docs", { drill: documentLinkDrillsIn("docs", "directory") });
    open("docs/b.md", { drill: true });
    resolveFocusedFile();
    directoryFiles = closeOtherFiles(directoryFiles, "docs/b.md");

    dispatch(CommonActions.goBack());
    expect(getState().routes.at(-1)?.params).toMatchObject({ path: ["docs"] });
    dispatch(CommonActions.goBack());
    expect(getState().routes.at(-1)?.key).toBe(readme);
    resolveFocusedFile();
    expect(getState().routes.map(({ name }) => name)).toEqual([parent]);
    expect(directoryFiles.tabs).toEqual([{ path: "docs/b.md" }]);

    open("README.md");
    resolveFocusedFile();
    expect(directoryFiles.activePath).toBe("README.md");
    directoryFiles = closeFile(directoryFiles, "README.md");
    open(directoryFiles.activePath!);
    resolveFocusedFile();
    expect(getState().routes.at(-1)?.params).toMatchObject({ path: ["docs", "b.md"] });
    directoryFiles = closeFile(directoryFiles, "docs/b.md");
    dispatch(CommonActions.goBack());
    expect(getState().routes.map(({ name }) => name)).toEqual([parent]);
    expect(directoryFiles.tabs).toHaveLength(0);
    expect(documentLinkDrillsIn("docs/without-metadata/", undefined)).toBe(true);
  },
);

it.each(viewerCases)("settles cold $viewer links without keeping history for files", (scenario) => {
  const { open, dispatch, getState } = viewerStack(scenario);
  const current = () => getState().routes[getState().index];
  open("README.md");
  dispatch(CommonActions.setParams({ fileOpened: true }));
  const readme = current();
  const openColdLink = (path: string) => {
    const origin = { ...(current()?.params as FileViewerRouteParams) };
    open(path, { documentLinkOrigin: origin });
    expect(getState().routes).toHaveLength(2);
    expect(current()).toMatchObject({ key: readme?.key, params: { path: [path] } });
    return origin;
  };

  const superseded = openColdLink("docs");
  open("README.md");
  dispatch(CommonActions.setParams({ fileOpened: true }));
  expect(settleDocumentLink(getState(), superseded, true)).toBeUndefined();
  const directory = openColdLink("docs");
  expect(settleDocumentLink(getState(), superseded, true)).toBeUndefined();
  dispatch(settleDocumentLink(getState(), directory, true)!);
  expect(getState().routes).toHaveLength(3);
  expect(current()?.key).not.toBe(readme?.key);
  expect(current()?.params).toEqual(expect.objectContaining({ path: ["docs"] }));
  expect(current()?.params).not.toHaveProperty("documentLinkOrigin");
  dispatch(CommonActions.goBack());
  expect(current()).toEqual(readme);
  expect(focusFileTab(openFile(emptyOpenFiles, "other.md"), "README.md", true)).toBeNull();

  const file = openColdLink("other.md");
  dispatch(settleDocumentLink(getState(), file, false)!);
  expect(getState().routes).toHaveLength(2);
  expect(current()).toMatchObject({ key: readme?.key, params: { fileOpened: true } });
  expect(settleDocumentLink(getState(), file, true)).toBeUndefined();
  dispatch(CommonActions.goBack());
  expect(getState().routes.map(({ name }) => name)).toEqual([scenario.parent]);
});

it.each([
  { select: { threadId: "b", environmentId: "env" }, mayOpen: false },
  { select: { threadId: "a", environmentId: "other" }, mayOpen: false },
  { select: { threadId: "a", environmentId: "env" }, mayOpen: true },
])("checks the live thread after deferred hydration ($select)", async ({ select, mayOpen }) => {
  const base = StackRouter({ initialRouteName: "Home" });
  const router = { ...base, ...workspaceDetailRouter(base) };
  const config = { routeNames: ["Home", "Thread"], routeParamList: {}, routeGetIdList: {} };
  let state = router.getInitialState(config);
  const selectThread = (params: typeof select) => {
    const action = selectWorkspaceDetail({ name: "Thread", params });
    const next = router.getStateForAction(
      state,
      action as unknown as Parameters<typeof base.getStateForAction>[1],
      config,
    );
    if (!next) throw new Error("Router rejected thread selection");
    state = router.getRehydratedState(next, config);
  };
  selectThread({ environmentId: "env", threadId: "a" });
  const key = state.routes[state.index]?.key;
  const hydration = Promise.withResolvers<void>();
  const allowed = hydrateForFocusedThread(() => hydration.promise, {
    getState: () => state,
    isFocused: () => true,
  });
  selectThread(select);
  expect(state.routes[state.index]?.key).toBe(key);
  hydration.resolve();
  expect(await allowed).toBe(mayOpen);
});
