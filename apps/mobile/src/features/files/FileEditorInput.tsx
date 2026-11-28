import { useCallback, useImperativeHandle, useRef } from "react";
import { TextInput, type TextInputInstance } from "react-native";
import { REVIEW_MONO_FONT_FAMILY } from "../review/reviewDiffRendering";
import { useAppearanceCodeSurface } from "../settings/appearance/useAppearanceCodeSurface";
import type { FileEditorInputProps } from "./FileEditorInput.types";

export function FileEditorInput({ ref, ...props }: FileEditorInputProps) {
  const input = useRef<TextInputInstance>(null);
  const snapshot = useRef(props.initial);
  const installed = useRef(false);
  const { codeSurface } = useAppearanceCodeSurface();
  const readSnapshot = useCallback(async () => snapshot.current, []);
  useImperativeHandle(ref, () => ({ snapshot: readSnapshot }), [readSnapshot]);
  return (
    <TextInput
      ref={input}
      defaultValue={props.initial.text}
      autoFocus={props.autoFocus}
      editable={props.writable}
      accessibilityLabel={props.label}
      multiline
      scrollEnabled
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      autoComplete="off"
      submitBehavior="newline"
      textAlignVertical="top"
      className="flex-1 px-3 py-3 text-foreground"
      style={{ fontFamily: REVIEW_MONO_FONT_FAMILY, fontSize: codeSurface.fontSize }}
      onLayout={() => {
        if (installed.current) return;
        installed.current = true;
        input.current?.setSelection(props.initial.caret, props.initial.caret);
      }}
      onChangeText={(text) => {
        snapshot.current = { ...snapshot.current, text };
        props.onTextChange(snapshot.current);
      }}
      onSelectionChange={(event) => {
        const caret = event.nativeEvent.selection.start;
        snapshot.current = { ...snapshot.current, caret };
        props.onCaretChange(caret);
      }}
    />
  );
}
