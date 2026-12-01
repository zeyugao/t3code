import { act, useImperativeHandle, type ComponentProps, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { FileEditor } from "./FileEditor";
import { fileEditKey } from "./file-edit-draft";
import { fileEditDraftStore } from "./file-edit-draft-store";
import type { SourceEditorInput } from "./SourceEditorInput";

const state = vi.hoisted(() => ({
  confirm: null as (() => void) | null,
}));

vi.mock("gt-react-native", () => ({ useGT: () => (text: string) => text }));
vi.mock("react-native", () => ({
  Keyboard: { dismiss: () => undefined },
  View: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardAvoidingView: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../components/ui/AppText", () => ({ AppText: () => null }));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/Dialog", () => ({
  confirm: ({ onConfirm }: { onConfirm: () => void }) => {
    state.confirm = onConfirm;
  },
}));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../components/ui/useBarInset", () => ({
  useBarOverlap: () => 0,
  useContentBottomInset: () => 0,
}));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: vi.fn() }));
vi.mock("../../state/projects", () => ({ projectEnvironment: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("./file-viewer-store", () => ({
  fileViewerStore: { startPositionCapture: () => undefined },
}));
vi.mock("./file-edit-draft-store", async () => {
  const { createFileEditDraftStore } = await import("./file-edit-draft");
  return {
    fileEditDraftStore: createFileEditDraftStore({
      load: async () => [],
      write: async () => {},
      clear: async () => {},
    }),
  };
});
vi.mock("./FileEditorInput", () => ({ FileEditorInput: () => null }));
vi.mock("./SourceFileSurface", () => ({ SourceFileSurface: () => null }));
vi.mock("./FileHeader", () => ({
  FileHeader: ({ actions }: ComponentProps<(typeof import("./FileHeader"))["FileHeader"]>) => {
    const discard = actions.find((action) => action.id === "discard-draft");
    return discard ? <button onClick={discard.onPress}>Discard draft</button> : null;
  },
}));
vi.mock("./SourceEditorInput", () => ({
  supportsSourceEditorBottomInset: true,
  SourceEditorInput: (props: ComponentProps<typeof SourceEditorInput>) => {
    useImperativeHandle(props.ref, () => ({
      snapshot: async () => ({ text: props.text, caret: 0 }),
      captureViewport: async () => null,
    }));
    return (
      <section data-text={props.text} data-revision={props.revision} data-editing={props.editing}>
        <button onClick={() => props.onTextChange({ text: "draft\n", caret: 5 })}>Type</button>
      </section>
    );
  },
}));

it("keeps the same source view and invalidates its document when discarding a draft", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const target = {
    environmentId: EnvironmentId.make("editor-fixture"),
    cwd: "/project",
    relativePath: "file.ts",
  };
  const lease = fileEditDraftStore.claim(target);
  const initial = {
    target,
    base: { revision: "original", original: "original\n", crlf: false, bom: false },
    text: "original\n",
    caret: 0,
  };
  const editSession = { lease, initial };
  const container = document.createElement("div");
  const root = createRoot(container);
  const noop = () => {};
  const render = (session: typeof editSession | null) =>
    root.render(
      <FileEditor
        session={session}
        ref={null}
        source={{
          text: initial.text,
          fileContents: initial.text,
          line: null,
          captureRef: null,
          viewerScope: { environmentId: target.environmentId, key: "fixture" },
          focused: true,
        }}
        isActive={() => true}
        canWrite
        connected
        header={{
          title: target.relativePath,
          path: target.relativePath,
          subtitle: "",
          activeMode: "source",
          hasFileInspector: false,
          canReadFiles: true,
          tabs: [],
          dirtyPaths: new Set(),
          actions: [],
          onBack: noop,
          onReturnToThread: noop,
          onSelectTab: noop,
          onCloseOtherFiles: noop,
        }}
        onCloseTab={noop}
        onLeave={() => render(null)}
        onSaved={noop}
      />,
    );

  try {
    await act(() => render(null));
    const mounted = container.querySelector("section")!;
    expect(mounted.dataset).toMatchObject({ text: initial.text, revision: "0", editing: "false" });

    await act(() => render(editSession));
    expect(container.querySelector("section")).toBe(mounted);
    expect(mounted.dataset.editing).toBe("true");

    await act(() => container.querySelector("button")!.click());
    expect(fileEditDraftStore.get(fileEditKey(target))?.text).toBe("draft\n");
    await act(() => {
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Discard draft")!
        .click();
      state.confirm!();
    });

    expect(container.querySelector("section")).toBe(mounted);
    expect(mounted.dataset).toMatchObject({ text: initial.text, revision: "1", editing: "false" });
    expect(fileEditDraftStore.get(fileEditKey(target))).toBeUndefined();
    expect(fileEditDraftStore.owns(lease)).toBe(false);
  } finally {
    await act(() => root.unmount());
    fileEditDraftStore.release(lease);
    vi.unstubAllGlobals();
  }
});
