import { requireNativeView, requireOptionalNativeModule } from "expo";
import { useEffect, useMemo, useState, type Ref } from "react";
import type { NativeSyntheticEvent, ViewProps } from "react-native";
import { themeColorToNativeColor } from "../../lib/mobileTheme";

import { resolveHighlightLanguage } from "../../lib/highlightLanguage";
import { highlightCode } from "../../lib/highlights";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { useAppearanceCodeSurface } from "../settings/appearance/useAppearanceCodeSurface";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import type { FileEditorInputHandle, FileEditorInputSnapshot } from "./FileEditorInput.types";
import type { FileReadingPosition } from "./file-viewer-state";
import { sourceHighlightRanges } from "./source-editor-document";

export interface SourceEditorInputHandle extends FileEditorInputHandle {
  readonly captureViewport: () => Promise<FileReadingPosition | null>;
}

type NativeProps = ViewProps & {
  readonly ref: Ref<SourceEditorInputHandle>;
  readonly document: {
    text: string;
    revision: number;
    line: number;
    offset: number;
    reveal: boolean;
  };
  readonly highlights: { text: string; ranges: ReadonlyArray<number> };
  readonly editing: boolean;
  readonly writable: boolean;
  readonly wordWrap: boolean;
  readonly label: string;
  readonly foreground: string;
  readonly gutterColor: string;
  readonly lineHighlight: string;
  readonly fontSize: number;
  readonly onTextChange: (event: NativeSyntheticEvent<FileEditorInputSnapshot>) => void;
  readonly onViewportChange: (event: NativeSyntheticEvent<FileReadingPosition>) => void;
};

const nativeControls = requireOptionalNativeModule<{
  supportsSourceEditor?: () => boolean;
  supportsSourceEditorBottomInset?: () => boolean;
}>("T3NativeControls");
const NativeSourceEditor = nativeControls?.supportsSourceEditor?.()
  ? requireNativeView<NativeProps>("T3NativeControls", "SourceEditor")
  : null;

export const supportsSourceEditor = NativeSourceEditor !== null;
export const supportsSourceEditorBottomInset =
  nativeControls?.supportsSourceEditorBottomInset?.() === true;
const editorStyle = { flex: 1 };

export function SourceEditorInput({
  ref,
  ...props
}: {
  readonly ref: Ref<SourceEditorInputHandle>;
  readonly text: string;
  readonly revision: number;
  readonly line: number | null;
  readonly position: FileReadingPosition | undefined;
  readonly path: string;
  readonly label: string;
  readonly editing: boolean;
  readonly writable: boolean;
  readonly onTextChange: (value: FileEditorInputSnapshot) => void;
  readonly onViewportChange: (position: FileReadingPosition) => void;
}) {
  const [opening] = useState(() => ({
    line: props.line ?? props.position?.line ?? 1,
    offset:
      props.line === null && props.position?.renderer !== "markdown"
        ? (props.position?.offset ?? 0)
        : 0,
    reveal: props.line !== null,
  }));
  const [live, setLive] = useState<{ source: string; revision: number; text: string } | null>(null);
  const source = props.text.replace(/\r\n?/g, "\n");
  const activeInput = live?.source === source && live.revision === props.revision ? live : null;
  const text = activeInput?.text ?? source;
  const [debounced, setDebounced] = useState(text);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Avoid running the source tokenizer on every keystroke.
  useEffect(() => {
    if (text === debounced) return;
    const timer = setTimeout(() => setDebounced(text), 250);
    return () => clearTimeout(timer);
  }, [text, debounced]);
  const { codeSurface, codeWordBreak } = useAppearanceCodeSurface();
  const { themeAppearance } = useAppearancePreferences();
  const colors = useUniwindTheme();
  const highlightedText = activeInput ? debounced : source;
  const { path } = props;
  const highlights = useMemo(
    () => ({
      text: highlightedText,
      ranges: sourceHighlightRanges(
        highlightedText,
        path,
        themeAppearance,
        highlightCode,
        resolveHighlightLanguage,
      ),
    }),
    [highlightedText, path, themeAppearance],
  );
  if (!NativeSourceEditor) return null;
  return (
    <NativeSourceEditor
      ref={ref}
      style={editorStyle}
      testID="source-file-editor"
      document={{ ...opening, text: source, revision: props.revision }}
      highlights={highlights}
      editing={props.editing}
      writable={props.writable}
      wordWrap={codeWordBreak}
      label={props.label}
      foreground={themeColorToNativeColor(colors["--color-foreground"])}
      gutterColor={themeColorToNativeColor(colors["--color-foreground-tertiary"])}
      lineHighlight={themeColorToNativeColor(colors["--color-primary"])}
      fontSize={codeSurface.fontSize}
      onTextChange={(event) => {
        const value = event.nativeEvent;
        setLive({ source, revision: props.revision, text: value.text });
        props.onTextChange(value);
      }}
      onViewportChange={(event) => props.onViewportChange(event.nativeEvent)}
    />
  );
}
