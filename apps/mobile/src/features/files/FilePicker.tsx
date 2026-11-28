import { useGT } from "gt-react-native";
import { useState, type ComponentProps, type ReactNode } from "react";

import { ScreenContent } from "../../components/ui/ScreenContent";
import { ScreenHeaderButton } from "../../components/ui/ScreenHeaderButton";
import { OpenFileList } from "./FileTreeBrowser";

type FilePickerView = "opened" | "browse";

export function FilePicker(props: {
  readonly opened: ComponentProps<typeof OpenFileList> | undefined;
  readonly renderHeader: (browse: boolean, toggle: ReactNode) => ReactNode;
  readonly children: ReactNode;
  readonly insetHorizontal?: boolean;
}) {
  const gt = useGT();
  const [view, setView] = useState<FilePickerView>();
  const opened = props.opened;
  const browse =
    !opened || (view ?? (opened.files.tabs.length > 0 ? "opened" : "browse")) === "browse";
  const toggle = opened ? (
    <ScreenHeaderButton
      accessibilityLabel={browse ? gt`Show opened files` : gt`Browse files`}
      icon={browse ? "square.stack" : "folder"}
      selected={!browse}
      onPress={() => setView(browse ? "opened" : "browse")}
      visibilityPriority="high"
    />
  ) : null;

  return (
    <>
      {props.renderHeader(browse, toggle)}
      <ScreenContent insetHorizontal={props.insetHorizontal} avoidsKeyboard>
        {!browse && opened ? <OpenFileList {...opened} /> : props.children}
      </ScreenContent>
    </>
  );
}
