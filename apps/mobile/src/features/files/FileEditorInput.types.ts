import type { Ref } from "react";

export interface FileEditorInputSnapshot {
  readonly text: string;
  readonly caret: number;
}

export interface FileEditorInputHandle {
  readonly snapshot: () => Promise<FileEditorInputSnapshot>;
}

export interface FileEditorInputProps {
  readonly ref?: Ref<FileEditorInputHandle>;
  readonly initial: FileEditorInputSnapshot;
  readonly autoFocus: boolean;
  readonly writable: boolean;
  readonly label: string;
  readonly onTextChange: (snapshot: FileEditorInputSnapshot) => void;
  readonly onCaretChange: (caret: number) => void;
}
