import { useGT } from "gt-react-native";
import {
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Keyboard, View } from "react-native";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";

import { AppText } from "../../components/ui/AppText";
import type { AppBarConfirm } from "../../components/ui/AppBar.types";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { useBarOverlap, useContentBottomInset } from "../../components/ui/useBarInset";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  fileEditBase,
  fileEditContents,
  fileEditFits,
  fileEditKey,
  fileEditLineForCaret,
  type FileEditSession,
} from "./file-edit-draft";
import { fileEditDraftStore } from "./file-edit-draft-store";
import { FileEditorInput } from "./FileEditorInput";
import { FileHeader, type FileHeaderProps } from "./FileHeader";
import type { FileEditorInputHandle, FileEditorInputSnapshot } from "./FileEditorInput.types";
import {
  SourceEditorInput,
  supportsSourceEditorBottomInset,
  type SourceEditorInputHandle,
} from "./SourceEditorInput";
import type { FileReadingPosition, ViewerScope } from "./file-viewer-state";
import { fileViewerStore } from "./file-viewer-store";
import type { FileScrollCapture } from "./file-reading-position";
import { SourceFileSurface } from "./SourceFileSurface";

export interface FileEditorControls {
  readonly confirm: AppBarConfirm;
  readonly leave: () => void;
  readonly leaveLabel: string;
  readonly saveThen?: (next: () => void) => void;
}

export interface FileEditorHandle {
  readonly finishInput: (next: () => void) => void;
}

export function FileEditor({
  session: editSession,
  source,
  ref,
  isActive,
  canWrite,
  connected,
  header,
  onCloseTab,
  onLeave,
  onSaved,
}: {
  readonly session: FileEditSession | null;
  readonly source?: {
    readonly text: string;
    readonly fileContents: string | null;
    readonly line: number | null;
    readonly position?: FileReadingPosition;
    readonly captureRef: Ref<FileScrollCapture>;
    readonly viewerScope: ViewerScope;
    readonly focused: boolean;
  };
  readonly ref: Ref<FileEditorHandle>;
  readonly isActive: () => boolean;
  readonly canWrite: boolean;
  readonly connected: boolean;
  readonly header: FileHeaderProps;
  readonly onCloseTab: (controls: FileEditorControls) => void;
  readonly onLeave: () => void;
  readonly onSaved: (line: number, reconciled: boolean) => void;
}) {
  const gt = useGT();
  const top = useBarOverlap();
  const bottom = useContentBottomInset();
  const saveFile = useAtomCommand(projectEnvironment.saveFile);
  const fetchLatest = useAtomCommand(projectEnvironment.readFileSnapshot);
  const input = useRef<FileEditorInputHandle>(null);
  const sourceInput = useRef<SourceEditorInputHandle>(null);
  const operation = useRef(false);
  const lease = editSession?.lease;
  const sessionAtMount = () =>
    editSession
      ? (fileEditDraftStore.latestInput(editSession.lease) ?? editSession.initial)
      : undefined;
  const [session, setSession] = useState(sessionAtMount);
  const [documentRevision, setDocumentRevision] = useState(0);
  const ownsLease = useSyncExternalStore(
    fileEditDraftStore.subscribe,
    () => lease !== undefined && fileEditDraftStore.owns(lease),
  );
  const [previous, setPrevious] = useState(editSession);
  const [initial, setInitial] = useState<FileEditorInputSnapshot | null>(session ?? null);
  const [reconciledText, setReconciledText] = useState<{
    readonly before: string | null;
    readonly saved: string;
  }>();
  const [edited, setEdited] = useState(
    session !== undefined && session.text !== session.base.original,
  );
  const [tooLarge, setTooLarge] = useState(false);
  const [pending, setPending] = useState<"save" | "read" | null>(null);
  const [error, setError] = useState<"failed" | "changed" | "missing" | "read-failed" | null>(null);
  const [latest, setLatest] = useState<{
    readonly contents: string;
    readonly revision?: string;
  } | null>(null);
  if (previous !== editSession) {
    const opening = sessionAtMount();
    setPrevious(editSession);
    setSession(opening);
    setInitial(opening ?? null);
    setEdited(opening !== undefined && opening.text !== opening.base.original);
    setTooLarge(false);
    setError(null);
    setLatest(null);
  }
  const storageError = useSyncExternalStore(
    fileEditDraftStore.subscribe,
    () => lease !== undefined && fileEditDraftStore.failed(fileEditKey(lease.target)),
  );
  const writable = canWrite && ownsLease && pending === null;
  const relativePath = header.path;
  const viewerScope = source?.viewerScope;
  const focused = source?.focused === true;
  const positionWriter = useRef<ReturnType<typeof fileViewerStore.startPositionCapture>>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bind native viewport samples to this file tab's lifetime.
  useLayoutEffect(() => {
    if (viewerScope && focused) {
      positionWriter.current = fileViewerStore.startPositionCapture(viewerScope, relativePath);
    }
  }, [viewerScope, focused, relativePath]);
  const recordPosition = (position: FileReadingPosition) => positionWriter.current?.(position);

  const record = ({ text, caret: position }: FileEditorInputSnapshot) => {
    if (!session || !lease || !fileEditDraftStore.owns(lease)) return;
    const caret = Math.max(0, Math.min(position, text.length));
    const last = fileEditDraftStore.latestInput(lease) ?? session;
    if (text === last.text && caret === last.caret) return;
    setEdited(text !== session.base.original);
    fileEditDraftStore.set({ target: session.target, base: session.base, text, caret }, lease);
    setTooLarge(false);
  };
  const readInput = async () => {
    const read = sourceInput.current ?? input.current;
    if (read !== null) return read.snapshot();
    return (lease && fileEditDraftStore.latestInput(lease)) ?? session ?? { text: "", caret: 0 };
  };
  const finishInput = (next: () => void) => {
    if (operation.current) return;
    operation.current = true;
    void readInput()
      .then(record, () => undefined)
      .finally(() => {
        operation.current = false;
        if (!isActive()) return;
        Keyboard.dismiss();
        next();
      });
  };
  useImperativeHandle(ref, () => ({ finishInput }));
  useImperativeHandle(source?.captureRef, () => async () => {
    const position = await sourceInput.current?.captureViewport();
    if (position) recordPosition(position);
  });
  const leave = () => finishInput(onLeave);
  const readLatest = (target: FileEditSession["initial"]["target"]) =>
    fetchLatest({
      environmentId: target.environmentId,
      input: {
        cwd: target.cwd,
        relativePath: target.relativePath,
        allowMissing: true,
        withRevision: true,
      },
    });
  const run = (kind: "save" | "read", perform: () => Promise<void | (() => void)>) => {
    operation.current = true;
    setPending(kind);
    void perform()
      .catch(() => setError(kind === "save" ? "failed" : "read-failed"))
      .finally(() => {
        operation.current = false;
        setPending(null);
      })
      .then((complete) => complete?.());
  };
  const save = (expectedRevision: string, after?: () => void) => {
    if (
      !session ||
      !lease ||
      !canWrite ||
      !connected ||
      operation.current ||
      !isActive() ||
      !fileEditDraftStore.owns(lease)
    )
      return;
    run("save", async () => {
      const state = await readInput();
      if (!isActive() || !fileEditDraftStore.owns(lease)) return;
      record(state);
      if (state.text === session.base.original) return after;
      const contents = fileEditContents(session.base, state.text);
      if (!fileEditFits(contents)) {
        setTooLarge(true);
        return;
      }
      const savedDraft = fileEditDraftStore.get(fileEditKey(session.target));
      const result = await saveFile({
        environmentId: session.target.environmentId,
        input: { cwd: session.target.cwd, relativePath, contents, expectedRevision },
      });
      setLatest(null);
      if (result._tag !== "Success") {
        setError("failed");
        return;
      }
      const reconciled = result.value._tag === "Changed";
      if (reconciled) {
        const fresh = await readLatest(session.target);
        if (
          fresh._tag !== "Success" ||
          !fresh.value.revision ||
          (fresh.value.hasUtf8Bom ? "\uFEFF" : "") + fresh.value.contents !== contents
        ) {
          setError(
            fresh._tag === "Success" && fresh.value.exists === false ? "missing" : "changed",
          );
          return;
        }
      } else if (result.value._tag === "Missing") {
        setError("missing");
        return;
      }
      if (reconciled && source)
        setReconciledText({ before: source.fileContents, saved: state.text });
      if (savedDraft) fileEditDraftStore.discard(session.target, savedDraft);
      return () => {
        if (!isActive() || !fileEditDraftStore.owns(lease)) return;
        Keyboard.dismiss();
        onSaved(fileEditLineForCaret(state.text, state.caret), reconciled);
        after?.();
      };
    });
  };
  const loadLatest = () => {
    if (!session || operation.current || !isActive()) return;
    run("read", async () => {
      const state = await readInput();
      record(state);
      setInitial(state);
      const result = await readLatest(session.target);
      if (result._tag !== "Success") {
        setError("read-failed");
      } else if (result.value.exists === false) {
        setError("missing");
      } else {
        const base = fileEditBase(result.value);
        setLatest({
          contents: result.value.contents,
          ...(base ? { revision: base.revision } : {}),
        });
        Keyboard.dismiss();
      }
    });
  };
  const reviewRevision = latest?.revision;
  const replace = () => {
    if (!reviewRevision) return;
    Dialog.confirm({
      title: gt("Replace the latest version?"),
      message: gt("Your draft will replace the version you just viewed."),
      confirmText: gt("Replace"),
      destructive: true,
      onConfirm: () => void save(reviewRevision),
    });
  };
  const issue = !session
    ? null
    : !ownsLease
      ? gt("This file is being edited in another view. Reopen it to continue.")
      : !canWrite
        ? gt("This connection no longer allows saving files.")
        : tooLarge
          ? gt("The edited file is too large to save.")
          : error === "changed"
            ? gt("The file changed on the computer. Your draft is kept.")
            : error === "missing"
              ? gt("The file was deleted on the computer. Your draft is kept.")
              : error === "failed"
                ? gt("Save not confirmed. Try again when connected.")
                : error === "read-failed"
                  ? gt("Could not load the latest version. Your draft is kept.")
                  : !connected
                    ? gt("Reconnect to save. Your draft is kept on this device.")
                    : null;
  const confirm =
    latest === null
      ? {
          label: gt("Save"),
          onPress: () => session && void save(session.base.revision),
          disabled: !edited || !writable || !connected,
          loading: pending === "save",
        }
      : {
          label: gt("Replace"),
          onPress: replace,
          disabled: !writable || !connected || !reviewRevision,
          loading: pending === "save",
        };
  const discard = () => {
    if (!session || !lease) return;
    const current = fileEditDraftStore.get(fileEditKey(session.target));
    if (!current || !fileEditDraftStore.owns(lease)) return;
    Dialog.confirm({
      title: gt("Discard the unsaved draft?"),
      confirmText: gt("Discard draft"),
      destructive: true,
      onConfirm: () => {
        if (fileEditDraftStore.owns(lease) && fileEditDraftStore.discard(session.target, current)) {
          fileEditDraftStore.release(lease);
          setDocumentRevision((revision) => revision + 1);
          Keyboard.dismiss();
          onLeave();
        }
      },
    });
  };
  if (reconciledText && source?.fileContents !== reconciledText.before)
    setReconciledText(undefined);
  const controls: FileEditorControls = {
    confirm,
    leave: latest !== null ? () => setLatest(null) : leave,
    leaveLabel: latest !== null ? gt("Back") : gt("Exit editing"),
    ...(latest === null && session
      ? { saveThen: (next: () => void) => void save(session.base.revision, next) }
      : {}),
  };
  return (
    <View className="flex-1 bg-sheet">
      <FileHeader
        {...header}
        editAction={session ? undefined : header.editAction}
        editor={session ? controls : undefined}
        actions={
          session
            ? [
                ...(edited
                  ? [
                      {
                        id: "copy-draft",
                        title: gt("Copy draft"),
                        icon: "doc.on.doc",
                        inline: false,
                        transfer: true,
                        onPress: () =>
                          void readInput().then(
                            (state) => copyTextWithHaptic(state.text),
                            () => undefined,
                          ),
                      },
                    ]
                  : []),
                ...(edited && ownsLease && pending === null
                  ? [
                      {
                        id: "discard-draft",
                        title: gt("Discard draft"),
                        icon: "xmark",
                        inline: false,
                        destructive: true,
                        onPress: discard,
                      },
                    ]
                  : []),
                ...header.actions
                  .filter(({ id }) => id === "close-file")
                  .map((action) => ({ ...action, onPress: () => onCloseTab(controls) })),
              ]
            : header.actions
        }
      />
      <ScreenContent>
        <KeyboardAvoidingView
          automaticOffset
          behavior="height"
          className="flex-1"
          style={{
            paddingTop: top,
            paddingBottom: source && supportsSourceEditorBottomInset ? 0 : bottom,
          }}
        >
          <View
            className="flex-1"
            importantForAccessibility={latest === null ? "auto" : "no-hide-descendants"}
            accessibilityElementsHidden={latest !== null}
          >
            {issue !== null || storageError ? (
              <View className="gap-2 px-4 py-2 bg-subtle">
                {issue ? (
                  <AppText accessibilityLiveRegion="polite" className="text-sm">
                    {issue}
                  </AppText>
                ) : null}
                {storageError ? (
                  <AppText accessibilityLiveRegion="polite" className="text-sm">
                    {gt("Draft could not be saved on this device.")}
                  </AppText>
                ) : null}
                {error === "changed" ||
                error === "missing" ||
                error === "read-failed" ||
                storageError ? (
                  <View className="flex-row flex-wrap gap-2">
                    {error !== "missing" && (error === "changed" || error === "read-failed") ? (
                      <Button
                        label={gt("View latest")}
                        size="compact"
                        loading={pending === "read"}
                        disabled={!connected || pending !== null}
                        onPress={() => void loadLatest()}
                      />
                    ) : null}
                    <Button
                      label={gt("Copy draft")}
                      size="compact"
                      onPress={() =>
                        void readInput().then(
                          (state) => copyTextWithHaptic(state.text),
                          () => undefined,
                        )
                      }
                    />
                  </View>
                ) : null}
              </View>
            ) : null}
            {source ? (
              <SourceEditorInput
                ref={sourceInput}
                text={session?.text ?? reconciledText?.saved ?? source.text}
                revision={documentRevision}
                line={source.line}
                position={source.position}
                editing={session !== undefined && latest === null}
                writable={writable && latest === null}
                label={gt("File source")}
                path={relativePath}
                onTextChange={record}
                onViewportChange={recordPosition}
              />
            ) : initial ? (
              <FileEditorInput
                ref={input}
                initial={initial}
                autoFocus
                writable={writable}
                label={gt("File source")}
                onTextChange={record}
                onCaretChange={(caret) => {
                  const last = lease && (fileEditDraftStore.latestInput(lease) ?? session);
                  if (last) record({ ...last, caret });
                }}
              />
            ) : null}
          </View>
          {latest !== null ? (
            <View
              className="absolute inset-x-0 flex-col bg-sheet-solid"
              style={{ top, bottom }}
              accessibilityViewIsModal
            >
              <AppText accessibilityRole="header" className="px-4 py-2 text-sm font-t3-medium">
                {gt("Latest version")}
              </AppText>
              <SourceFileSurface contents={latest.contents} path={relativePath} embedded />
            </View>
          ) : null}
        </KeyboardAvoidingView>
      </ScreenContent>
    </View>
  );
}
