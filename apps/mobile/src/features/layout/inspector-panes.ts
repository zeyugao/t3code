import { useEffect, useState, type ReactNode } from "react";

export interface InspectorPane {
  readonly key: string;
  readonly render: () => ReactNode;
  /** Opening one of these panes soon mounts the others too, so switching between them is instant. */
  readonly prewarm?: boolean;
}

/** What a route shows in the workspace's inspector: its panes and the one on screen. */
export interface InspectorContent {
  readonly panes: ReadonlyArray<InspectorPane>;
  readonly active: string;
  /** The panes the active one was opened from, bottom first. Going back uncovers the last one. */
  readonly beneath?: ReadonlyArray<string>;
  /** The active pane opens over those the route below was showing, in place of `beneath`. */
  readonly overRouteBelow?: boolean;
  /** Temporarily focus the main pane without changing the user's sidebar preferences. */
  readonly presentation?:
    | { readonly mode: "expanded"; readonly onHide: () => void }
    | { readonly mode: "fullscreen"; readonly onOpen: () => void };
  /** A failed pane renders again when one of these changes. */
  readonly resetKeys?: ReadonlyArray<unknown>;
}

/**
 * Puts the active pane over the ones `below` shows. Those keep rendering as `below` left them, so
 * going back uncovers them unchanged.
 */
export function stackInspectorOver(
  content: InspectorContent,
  below: InspectorContent | undefined,
): InspectorContent {
  if (!below) return content;
  const beneath = [...(below.beneath ?? []), below.active];
  if (beneath.includes(content.active)) return content;
  return {
    ...content,
    beneath,
    panes: [
      ...content.panes.filter((pane) => !beneath.includes(pane.key)),
      ...below.panes.filter((pane) => beneath.includes(pane.key)),
    ],
  };
}

const PREWARM_DELAY_MS = 350;

export interface MountedInspectorPane {
  /**
   * The pane's key after those beneath it. A native stack only changes at its top, so a pane opened
   * from somewhere else has to be another screen.
   */
  readonly path: string;
  /** Undefined once its owner stops listing it; its screen can still be sliding away. */
  readonly pane: InspectorPane | undefined;
  readonly active: boolean;
  /** On the stack: the active pane, or one beneath it. */
  readonly attached: boolean;
}

/**
 * The panes to keep mounted: every pane opened since the inspector appeared, plus prewarmed ones.
 * A mounted pane keeps its state and scroll position while another is on screen. They come in the
 * order they opened, so a pane always follows those beneath it and never moves.
 */
export function useMountedInspectorPanes(
  content: InspectorContent | undefined,
): ReadonlyArray<MountedInspectorPane> {
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set());
  const active = content?.active;
  const prewarms = content?.panes.filter((pane) => pane.prewarm) ?? [];
  const prewarmSignature = prewarms.some((pane) => pane.key === active)
    ? prewarms.map((pane) => pane.key).join("\n")
    : "";

  const stack = active === undefined ? [] : [...(content?.beneath ?? []), active];
  const paths = stack.map((_, index) => stack.slice(0, index + 1).join("/"));
  if (paths.some((path) => !opened.has(path))) {
    setOpened(new Set([...opened, ...paths]));
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prewarms the other panes on a timer after one opens
  useEffect(() => {
    if (prewarmSignature === "") return;
    const timeout = setTimeout(() => {
      setOpened((current) => {
        const keys = prewarmSignature.split("\n");
        return keys.every((key) => current.has(key)) ? current : new Set([...current, ...keys]);
      });
    }, PREWARM_DELAY_MS);
    return () => clearTimeout(timeout);
  }, [prewarmSignature]);

  return [...opened].map((path) => {
    const key = path.slice(path.lastIndexOf("/") + 1);
    const pane = content?.panes.find((candidate) => candidate.key === key);
    return {
      path,
      pane,
      active: pane !== undefined && path === paths.at(-1),
      attached: pane !== undefined && paths.includes(path),
    };
  });
}
