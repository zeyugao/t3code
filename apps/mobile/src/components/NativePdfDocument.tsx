import { requireNativeView } from "expo";
import { useState } from "react";
import type { ViewProps } from "react-native";

export interface NativePdfDocumentProps {
  readonly uri: string;
  readonly page: number;
  readonly password?: string | undefined;
  readonly onPageChange?: ((page: number) => void) | undefined;
  readonly onPasswordRequired: (incorrect: boolean) => void;
  readonly onError: () => void;
  readonly onLinkPress: (href: string) => void;
}

const NativeView = requireNativeView<
  ViewProps & {
    uri: string;
    initialPage: number;
    password: string;
    onPageChange?: (event: { nativeEvent: { page: number } }) => void;
    onPasswordRequired: (event: { nativeEvent: { incorrect: boolean } }) => void;
    onError: () => void;
    onLinkPress: (event: { nativeEvent: { url: string } }) => void;
  }
>("T3WorkspacePdf");

export function NativePdfDocument(props: NativePdfDocumentProps) {
  const [initialPage] = useState(props.page);
  return (
    <NativeView
      style={{ flex: 1, width: "100%" }}
      uri={props.uri}
      initialPage={initialPage}
      password={props.password ?? ""}
      onPageChange={(event) => props.onPageChange?.(event.nativeEvent.page)}
      onPasswordRequired={(event) => props.onPasswordRequired(event.nativeEvent.incorrect)}
      onError={props.onError}
      onLinkPress={(event) => props.onLinkPress(event.nativeEvent.url)}
    />
  );
}
