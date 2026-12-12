import { useMemo, useState } from "react";
import Pdf from "react-native-pdf-jsi";

import type { NativePdfDocumentProps } from "./NativePdfDocument";

export function NativePdfDocument(props: NativePdfDocumentProps) {
  const [initialPage] = useState(() => props.page - 1);
  const source = useMemo(() => ({ uri: props.uri }), [props.uri]);
  return (
    <Pdf
      source={source}
      initialPage={initialPage}
      password={props.password}
      enableAnnotationRendering
      enableDoubleTapZoom
      onPageChange={({ page }) => props.onPageChange?.(page + 1)}
      onPasswordRequired={({ incorrect }) => props.onPasswordRequired(incorrect)}
      onLinkPress={({ url }) => props.onLinkPress(url)}
      onError={props.onError}
      style={{ flex: 1, width: "100%" }}
    />
  );
}
