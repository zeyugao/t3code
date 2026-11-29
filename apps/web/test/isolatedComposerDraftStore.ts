import { useComposerDraftStore } from "../src/composerDraftStore";

/** Browser test files share localStorage even when their stores are isolated. */
export function isolateComposerDraftStore(): Disposable {
  const store = useComposerDraftStore;
  const previousState = store.getState();
  const previousOptions = store.persist.getOptions();
  store.persist.setOptions({
    storage: {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    },
  });
  store.setState(store.getInitialState(), true);
  return {
    [Symbol.dispose]() {
      store.setState(previousState, true);
      store.persist.setOptions(previousOptions);
    },
  };
}
