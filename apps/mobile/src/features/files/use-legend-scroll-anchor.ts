import type { LegendListRef } from "@legendapp/list/react-native";
import { useCallback, useEffectEvent, useLayoutEffect, useRef } from "react";
import { visibleLegendAnchor } from "./file-reading-position";

export function useLegendScrollAnchor(
  enabled: boolean,
  topInset: number,
  keyAtIndex: (index: number) => string | undefined,
  onAnchor: (anchor: { key: string; offset: number }) => void,
  automaticBottomInset?: number,
  separatorSize = 0,
) {
  const ref = useRef<LegendListRef>(null);
  const reportedTopInset = enabled && automaticBottomInset !== undefined ? topInset : undefined;
  const attachList = useCallback(
    (list: LegendListRef | null) => {
      ref.current = list;
      // RN reports contentInset, not UIKit's adjustedContentInset, to LegendList.
      if (reportedTopInset !== undefined)
        list?.reportContentInset({ top: reportedTopInset, bottom: automaticBottomInset });
    },
    [reportedTopInset, automaticBottomInset],
  );
  const scroll = useRef({
    active: false,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
  });
  const readVisibleAnchor = (list: LegendListRef | null) => {
    const anchor = list?.anchorVisibleContent({ hold: false });
    if (!list || !anchor) return;
    const state = list.getState();
    const index = state.indexByKey(anchor.key);
    if (index === undefined) return;
    const visible = visibleLegendAnchor(
      { index, offset: anchor.offset },
      topInset,
      state.data.length,
      separatorSize === 0
        ? state.sizeAtIndex
        : (index) => {
            const start = state.positionAtIndex(index);
            const next = state.positionAtIndex(index + 1);
            return start !== undefined && next !== undefined
              ? next - start
              : state.sizeAtIndex(index);
          },
      separatorSize,
    );
    const key = keyAtIndex(visible.index);
    return key === undefined ? undefined : { key, offset: visible.offset };
  };
  const capture = (list: LegendListRef | null) => {
    const anchor = readVisibleAnchor(list);
    if (anchor) onAnchor(anchor);
  };
  const captureOnDetach = useEffectEvent(capture);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- captures an interrupted user scroll before the list detaches
  useLayoutEffect(() => {
    const list = ref.current;
    const gesture = scroll.current;
    if (!enabled || !list) return;
    return () => {
      clearTimeout(gesture.timer);
      if (gesture.active) captureOnDetach(list);
      gesture.active = false;
    };
  }, [enabled]);
  const start = () => {
    clearTimeout(scroll.current.timer);
    scroll.current.active = true;
  };
  const stop = () => {
    clearTimeout(scroll.current.timer);
    if (!scroll.current.active) return;
    scroll.current.active = false;
    capture(ref.current);
  };
  return {
    attachList,
    readAnchor: () => readVisibleAnchor(ref.current),
    holdVisibleContent: (survives: (key: string) => boolean) => {
      if (!enabled) return;
      const list = ref.current;
      const anchor = readVisibleAnchor(list);
      if (anchor && survives(anchor.key)) list?.anchorVisibleContent({ key: anchor.key });
    },
    capture: () => capture(ref.current),
    captureIfScrolling: () => {
      if (scroll.current.active) capture(ref.current);
    },
    scrollEvents: enabled
      ? {
          onScrollBeginDrag: start,
          onMomentumScrollBegin: start,
          onScrollEndDrag: () => {
            // Momentum begins just after the drag-end event; don't capture the landing twice.
            clearTimeout(scroll.current.timer);
            scroll.current.timer = setTimeout(stop, 100);
          },
          onMomentumScrollEnd: stop,
          onScrollToTop: () => capture(ref.current),
        }
      : {},
  };
}
