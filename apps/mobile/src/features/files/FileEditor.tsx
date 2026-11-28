import { useGT } from "gt-react-native";
import { type Ref, useImperativeHandle, useRef, useState, useSyncExternalStore } from "react";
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
  session: { initial: opening, lease },
  ref,
  isActive,
  canWrite,
  connected,
  header,
  onCloseTab,
  onLeave,
  onSaved,
}: {
  readonly session: FileEditSession;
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
  const [session] = useState(() => fileEditDraftStore.latestInput(lease) ?? opening);
  const input = useRef<FileEditorInputHandle>(null);
  const operation = useRef(false);
  const ownsLease = useSyncExternalStore(fileEditDraftStore.subscribe, () =>
    fileEditDraftStore.owns(lease),
  );
  const [initial, setInitial] = useState<FileEditorInputSnapshot>(() => session);
  const snapshot = useRef<FileEditorInputSnapshot>(initial);
  const [edited, setEdited] = useState(session.text !== session.base.original);
  const [tooLarge, setTooLarge] = useState(false);
  const [pending, setPending] = useState<"save" | "read" | null>(null);
  const [error, setError] = useState<"failed" | "changed" | "missing" | "read-failed" | null>(null);
  const [latest, setLatest] = useState<{
    readonly contents: string;
    readonly revision?: string;
  } | null>(null);
  const draftKey = fileEditKey(session.target);
  const storageError = useSyncExternalStore(fileEditDraftStore.subscribe, () =>
    fileEditDraftStore.failed(draftKey),
  );
  const { environmentId, cwd, relativePath } = session.target;
  const writable = canWrite && ownsLease && pending === null;

  const record = ({ text, caret: position }: FileEditorInputSnapshot) => {
    const caret = Math.max(0, Math.min(position, text.length));
    if (text === snapshot.current.text && caret === snapshot.current.caret) return;
    snapshot.current = { text, caret };
    setEdited(text !== session.base.original);
    fileEditDraftStore.set({ target: session.target, base: session.base, text, caret }, lease);
    setTooLarge(false);
  };
  const readInput = async () => {
    const read = input.current;
    if (read === null) return snapshot.current;
    return read.snapshot();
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
  const leave = () => finishInput(onLeave);
  const readLatest = () =>
    fetchLatest({
      environmentId,
      input: { cwd, relativePath, allowMissing: true, withRevision: true },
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
      const savedDraft = fileEditDraftStore.get(draftKey);
      const result = await saveFile({
        environmentId,
        input: { cwd, relativePath, contents, expectedRevision },
      });
      setLatest(null);
      if (result._tag !== "Success") {
        setError("failed");
        return;
      }
      const reconciled = result.value._tag === "Changed";
      if (reconciled) {
        const fresh = await readLatest();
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
    if (operation.current || !isActive()) return;
    run("read", async () => {
      const state = await readInput();
      record(state);
      setInitial(state);
      const result = await readLatest();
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
  const issue = !ownsLease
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
          onPress: () => void save(session.base.revision),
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
    const current = fileEditDraftStore.get(draftKey);
    if (!current || !fileEditDraftStore.owns(lease)) return;
    Dialog.confirm({
      title: gt("Discard the unsaved draft?"),
      confirmText: gt("Discard draft"),
      destructive: true,
      onConfirm: () => {
        if (fileEditDraftStore.owns(lease) && fileEditDraftStore.discard(session.target, current)) {
          Keyboard.dismiss();
          onLeave();
        }
      },
    });
  };
  const controls: FileEditorControls = {
    confirm,
    leave: latest !== null ? () => setLatest(null) : leave,
    leaveLabel: latest !== null ? gt("Back") : gt("Exit editing"),
    ...(latest === null
      ? { saveThen: (next: () => void) => void save(session.base.revision, next) }
      : {}),
  };
  return (
    <View className="flex-1 bg-sheet">
      <FileHeader
        {...header}
        editAction={undefined}
        editor={controls}
        actions={[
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
        ]}
      />
      <ScreenContent>
        <KeyboardAvoidingView
          automaticOffset
          behavior="height"
          className="flex-1"
          style={{ paddingTop: top, paddingBottom: bottom }}
        >
          {latest !== null ? (
            <>
              <AppText accessibilityRole="header" className="px-4 py-2 text-sm font-t3-medium">
                {gt("Latest version")}
              </AppText>
              <SourceFileSurface contents={latest.contents} path={relativePath} embedded />
            </>
          ) : (
            <>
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
                        onPress={() => void copyTextWithHaptic(snapshot.current.text)}
                      />
                    </View>
                  ) : null}
                </View>
              ) : null}
              <FileEditorInput
                ref={input}
                initial={initial}
                autoFocus
                writable={writable}
                label={gt("File source")}
                onTextChange={record}
                onCaretChange={(caret) => record({ ...snapshot.current, caret })}
              />
            </>
          )}
        </KeyboardAvoidingView>
      </ScreenContent>
    </View>
  );
}
