import { useGT } from "gt-react-native";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Split, Stack } from "react-native-screens";

import { RenderErrorBoundary, RenderFailureView } from "../../components/RenderErrorBoundary";
import { PaneContext } from "../../components/ui/Pane";
import { GLASS_HEADER_OPTIONS } from "../../native/glass-header-options";
import { NativeColumnContent } from "../../native/NativeColumnContent.ios";
import { V5StackHeader } from "../../native/V5StackHeader.ios";
import { WorkspaceSlotOptionsContext } from "../../native/v5-workspace-context";
import {
  InspectorCloseContext,
  useInspectorBarSlot,
  type InspectorBarStore,
} from "./inspector-bar-store";
import {
  useMountedInspectorPanes,
  type InspectorContent,
  type InspectorPane,
  type MountedInspectorPane,
} from "./inspector-panes";

// A pane without an AppBar has no bar; one with it gets the glass the workspace's screens get.
const PANE_HEADER_OPTIONS = { ...GLASS_HEADER_OPTIONS, headerShown: false };

function PaneHeader(props: { readonly store: InspectorBarStore }) {
  const options = useSyncExternalStore(props.store.subscribe, props.store.getSnapshot);
  // Its own search identity, so opening the inspector doesn't morph the sidebar's search into it.
  return (
    <V5StackHeader
      // Panes draw their own Back, which asks their owner to go back.
      options={{ ...PANE_HEADER_OPTIONS, ...options, headerBackVisible: false }}
      canGoBack={false}
      searchIdentifier="inspector-search"
    />
  );
}

function PaneScreenContent(props: {
  readonly pane: InspectorPane;
  readonly resetKeys: ReadonlyArray<unknown> | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { store, slot } = useInspectorBarSlot();
  const content = (
    <WorkspaceSlotOptionsContext value={slot}>
      <RenderErrorBoundary
        resetKeys={props.resetKeys}
        renderFallback={(fallback) => (
          <RenderFailureView {...fallback} title={gt`The inspector couldn't be displayed`} />
        )}
      >
        {props.pane.render()}
      </RenderErrorBoundary>
    </WorkspaceSlotOptionsContext>
  );
  return (
    <InspectorCloseContext value={props.onClose}>
      <PaneContext value="inspector">
        <PaneHeader store={store} />
        <NativeColumnContent>{content}</NativeColumnContent>
      </PaneContext>
    </InspectorCloseContext>
  );
}

function PaneScreen(props: {
  readonly mounted: MountedInspectorPane;
  readonly resetKeys: ReadonlyArray<unknown> | undefined;
  readonly onClose: () => void;
  readonly overlay?: ReactNode;
}) {
  const { path, pane, active, attached } = props.mounted;
  const [onScreen, setOnScreen] = useState(false);
  // Panes empty themselves once inactive, so one sliding away or being covered keeps its last
  // active content until UIKit has finished.
  const [shown, setShown] = useState(pane);
  if ((active || !onScreen) && shown !== pane) setShown(pane);
  return (
    <Stack.Screen
      screenKey={`inspector:${path}`}
      activityMode={attached ? "attached" : "detached"}
      // The inspector's owner decides what is on the stack, and a back swipe would fight the
      // resize handle on the column's leading edge.
      preventNativeDismiss
      onWillAppear={() => setOnScreen(true)}
      onDidDisappear={() => setOnScreen(false)}
    >
      <PaneScreenContent pane={shown} resetKeys={props.resetKeys} onClose={props.onClose} />
      {active ? props.overlay : null}
    </Stack.Screen>
  );
}

/**
 * The inspector column's panes, each a screen of its stack like the detail column's routes.
 * Only the active one and those beneath it are attached, so UIKit sees one bar, one toolbar and
 * one scroll view.
 * The inspector stays mounted without panes: Split.Host recreates its columns when it appears.
 */
export function InspectorColumnScreens(props: {
  readonly content: InspectorContent | undefined;
  readonly onClose: () => void;
  /** Drawn over the active pane. */
  readonly overlay?: ReactNode;
}) {
  const panes = useMountedInspectorPanes(props.content);
  return (
    <Split.Inspector>
      <Stack.Host>
        {panes.map((mounted) => (
          <PaneScreen
            key={mounted.path}
            mounted={mounted}
            resetKeys={props.content?.resetKeys}
            onClose={props.onClose}
            overlay={props.overlay}
          />
        ))}
      </Stack.Host>
    </Split.Inspector>
  );
}

/** The inspector's panes where it has no column: a native stack of their own. */
export function InspectorPanes(props: {
  readonly content: InspectorContent | undefined;
  readonly onClose: () => void;
}) {
  const panes = useMountedInspectorPanes(props.content);
  if (panes.length === 0) return null;
  return (
    <Stack.Host>
      {panes.map((mounted) => (
        <PaneScreen
          key={mounted.path}
          mounted={mounted}
          resetKeys={props.content?.resetKeys}
          onClose={props.onClose}
        />
      ))}
    </Stack.Host>
  );
}
