import { requireNativeView } from "expo";
import type { NativeSyntheticEvent, ViewProps } from "react-native";
import { withUniwind } from "uniwind";
import { useAppearanceCodeSurface } from "../settings/appearance/useAppearanceCodeSurface";
import type { FileEditorInputProps, FileEditorInputSnapshot } from "./FileEditorInput.types";

type NativeProps = Pick<FileEditorInputProps, "ref" | "label" | "writable" | "autoFocus"> &
  ViewProps & {
    readonly color?: string;
    readonly fontSize: number;
    readonly initialText: string;
    readonly initialCaret: number;
    readonly onTextChange: (event: NativeSyntheticEvent<FileEditorInputSnapshot>) => void;
    readonly onCaretChange: (event: NativeSyntheticEvent<{ caret: number }>) => void;
  };

const NativeFileEditor = withUniwind(
  requireNativeView<NativeProps>("T3NativeControls", "FileEditor"),
  {
    color: { fromClassName: "colorClassName", styleProperty: "color" },
  },
);

export function FileEditorInput({
  initial,
  onTextChange,
  onCaretChange,
  ...props
}: FileEditorInputProps) {
  const { codeSurface } = useAppearanceCodeSurface();
  return (
    <NativeFileEditor
      {...props}
      initialText={initial.text}
      initialCaret={initial.caret}
      colorClassName="text-foreground"
      fontSize={codeSurface.fontSize}
      onTextChange={(event) => onTextChange(event.nativeEvent)}
      onCaretChange={(event) => onCaretChange(event.nativeEvent.caret)}
      style={{ flex: 1 }}
    />
  );
}
