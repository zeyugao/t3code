import type { NativeStackNavigationOptions } from "@react-navigation/native-stack";
import { createContext, useMemo, useState } from "react";

/** False keeps the inspector bar when the main pane owns the layout controls. */
export const InspectorCloseContext = createContext<(() => void) | false | null>(null);

const NO_ROUTES: ReadonlyMap<string, object> = new Map();

/** Bar options a pane sets. External so a write re-renders the bar, not the pane. */
export function createInspectorBarStore() {
  let snapshot: NativeStackNavigationOptions | undefined;
  const listeners = new Set<() => void>();
  return {
    set(options: NativeStackNavigationOptions) {
      snapshot = { ...snapshot, ...options };
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
  };
}

export type InspectorBarStore = ReturnType<typeof createInspectorBarStore>;

/** Routes a pane's AppBar options into its own bar instead of the thread route's. */
export function useInspectorBarSlot() {
  const [store] = useState(createInspectorBarStore);
  const slot = useMemo(
    () => ({
      byRoute: NO_ROUTES,
      set: (_routeKey: string, options: object) => store.set(options),
    }),
    [store],
  );
  return { store, slot };
}
