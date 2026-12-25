import {
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { View } from "react-native";

import { ScreenContent } from "../../components/ui/ScreenContent";
import { ThreadDetailScreen, type ThreadDetailScreenProps } from "./ThreadDetailScreen";

type ThreadScreenContent =
  | { readonly props: ThreadDetailScreenProps; readonly header?: ReactNode }
  | { readonly fallback: ReactNode; readonly header?: ReactNode };

type Handler = (...args: never[]) => unknown;

export function createThreadScreenStore() {
  let current: ThreadScreenContent | null = null;
  // One function per handler prop that calls the controller's latest handler, so a handler the
  // controller recreates does not re-render the thread screen. Each thread gets its own set, so a
  // send that awaits before calling its handler still reaches the thread it started on.
  let handlers = {
    thread: null as string | null,
    latest: {} as Record<string, unknown>,
    stable: new Map<string, Handler>(),
  };
  const handler = (key: string) => {
    const set = handlers;
    let stable = set.stable.get(key);
    if (stable === undefined) {
      stable = (...args) => (set.latest[key] as Handler | undefined)?.(...args);
      set.stable.set(key, stable);
    }
    return stable;
  };
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    publish: (content: ThreadScreenContent) => {
      let next = content;
      if ("props" in content) {
        const latest = content.props as unknown as Record<string, unknown>;
        const thread = threadKey(content.props);
        if (thread !== handlers.thread) handlers = { thread, latest, stable: new Map() };
        else handlers.latest = latest;
        const shown = current !== null && "props" in current ? current : null;
        const shownProps = (shown?.props ?? {}) as Record<string, unknown>;
        // Controllers rebuild arrays and records with the same contents on most renders; the
        // screen keeps the ones it has, so its memoized feed and composer skip the update.
        const props = Object.fromEntries(
          Object.entries(latest).map(([key, value]) => [
            key,
            typeof value === "function"
              ? handler(key)
              : sameContents(shownProps[key], value)
                ? shownProps[key]
                : value,
          ]),
        ) as unknown as ThreadDetailScreenProps;
        const sameProps = shown !== null && shallowEqual(shown.props, props);
        // Unchanged props keep their identity, so only the header re-renders when it alone changed.
        if (sameProps && shown.header === content.header) return;
        next = { props: sameProps ? shown.props : props, header: content.header };
      }
      current = next;
      for (const listener of listeners) listener();
    },
  };
}

function threadKey(props: ThreadDetailScreenProps): string | null {
  const thread = props.selectedThread as ThreadDetailScreenProps["selectedThread"] | undefined;
  return thread === undefined ? null : `${thread.environmentId}:${thread.id}`;
}

function sameContents(previous: unknown, next: unknown): boolean {
  if (Object.is(previous, next)) return true;
  if (Array.isArray(previous) && Array.isArray(next)) {
    return previous.length === next.length && previous.every((item, index) => item === next[index]);
  }
  return isPlainRecord(previous) && isPlainRecord(next) && shallowEqual(previous, next);
}

function isPlainRecord(value: unknown): value is object {
  if (typeof value !== "object" || value === null) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function shallowEqual(previous: object, next: object): boolean {
  const previousRecord = previous as Record<string, unknown>;
  const nextRecord = next as Record<string, unknown>;
  const keys = Object.keys(nextRecord);
  return (
    keys.length === Object.keys(previousRecord).length &&
    keys.every(
      (key) =>
        Object.hasOwn(previousRecord, key) && Object.is(previousRecord[key], nextRecord[key]),
    )
  );
}

export type ThreadScreenStore = ReturnType<typeof createThreadScreenStore>;

interface ThreadScreenPublisher {
  readonly store: ThreadScreenStore;
  /** Of the routes that share a thread screen, only the one in front publishes to it. */
  readonly publishes: boolean;
}

const ThreadScreenContext = createContext<ThreadScreenPublisher | null>(null);

/** Set where the navigator draws the thread screen, so routes only publish to it. */
export const SharedThreadScreenContext = createContext<ThreadScreenPublisher | null>(null);

export function ThreadScreenOutlet({ store }: { readonly store: ThreadScreenStore }) {
  const content = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const screenProps = content !== null && "props" in content ? content.props : null;
  const fallback = content !== null && "fallback" in content ? content.fallback : null;
  // Built apart from the header, so a header change alone doesn't re-render the thread.
  const body = (
    <ScreenContent surface="canvas">
      {screenProps === null ? fallback : <ThreadDetailScreen {...screenProps} />}
    </ScreenContent>
  );
  return (
    <View className="flex-1 bg-screen android:bg-header">
      {content?.header}
      {content === null ? null : body}
    </View>
  );
}

// Controllers can change from draft to live without replacing the native screen,
// the keyboard host, or the editor. Publish before paint to avoid an intermediate frame.
export function ThreadScreenHost({ children }: { readonly children: ReactNode }) {
  const [store] = useState(createThreadScreenStore);
  const shared = useContext(SharedThreadScreenContext);
  return (
    <ThreadScreenContext.Provider value={shared ?? { store, publishes: true }}>
      {children}
      {shared ? null : <ThreadScreenOutlet store={store} />}
    </ThreadScreenContext.Provider>
  );
}

/** Handler props reach the screen as stable functions; call them from handlers and effects only. */
export function ThreadScreenBinding({
  header,
  ...props
}: ThreadDetailScreenProps & { readonly header?: ReactNode }) {
  const { store, publishes } = useContext(ThreadScreenContext)!;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the route's thread screen props to the external store the outlet reads
  useLayoutEffect(() => {
    if (publishes) store.publish({ props, header });
  });
  return null;
}

export function ThreadScreenFallback({
  children,
  header,
}: {
  readonly children: ReactNode;
  readonly header?: ReactNode;
}) {
  const { store, publishes } = useContext(ThreadScreenContext)!;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the fallback content and header to the external store the outlet reads
  useLayoutEffect(() => {
    if (publishes) store.publish({ fallback: children, header });
  });
  return null;
}
