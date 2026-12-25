import { createContext } from "react";

import type { FileHeaderProps } from "./FileHeader";

export type FileLayout = NonNullable<FileHeaderProps["layout"]>;

/** Set by a navigator that decides from a file's layout whether the file has a screen of its own. */
export const ThreadFileViewContext = createContext<{
  readonly view: FileLayout;
  readonly setView: (view: FileLayout) => void;
  /** Back beside its chat, the file's own screen is still sliding away and needs its content. */
  readonly leaving: boolean;
} | null>(null);
