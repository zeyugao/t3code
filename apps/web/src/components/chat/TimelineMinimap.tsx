import { resolveTimelineMinimapPreview, type TimelineMinimapItem } from "./timelineMinimapItems";
import { useImperativeHandle, useRef, useState, type MouseEvent, type Ref } from "react";
import { T, useGT, useMessages } from "gt-react";
import { threadErrorText } from "@t3tools/client-runtime/state/threads";
import {
  ChevronDownIcon,
  ChevronUpIcon,
  ChevronsUpIcon,
  LoaderCircleIcon,
  type LucideIcon,
} from "lucide-react";
import { Button } from "../ui/button";
import {
  resolveTimelineMinimapHeightStyle,
  resolveTimelineMinimapIndexFromPointer,
  resolveTimelineMinimapMarkCount,
  resolveTimelineMinimapMarkIndex,
  resolveTimelineMinimapNavigationInteractive,
  resolveTimelineMinimapTopPercent,
  TIMELINE_MINIMAP_MIN_ITEMS,
} from "./MessagesTimeline.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import { observeResize } from "~/lib/observeResize";
import type { MessagesTimelineHistoryControls } from "./MessagesTimeline";

// A release outside the window can skip `mouseup`, so the next button-free
// `mousemove` also counts.
function onMouseButtonsReleased(target: HTMLElement, onRelease: () => void): () => void {
  const view = target.ownerDocument.defaultView ?? window;
  const check = (event: globalThis.MouseEvent) => {
    if (event.buttons !== 0) return;
    stop();
    onRelease();
  };
  const stop = () => {
    view.removeEventListener("mouseup", check);
    view.removeEventListener("mousemove", check);
  };
  view.addEventListener("mouseup", check);
  view.addEventListener("mousemove", check);
  return stop;
}

export function TimelineMinimap({
  ref,
  hasPersistentGutter,
  hitStrip: { left: hitStripLeft, width: hitStripWidth },
  items,
  historyControls,
  stripMap,
  onWheel,
  onSelect,
  onRestoreFocus,
}: {
  hasPersistentGutter: boolean;
  hitStrip: { left: number; width: number };
  ref: Ref<{
    setCurrentIndex(index: number | null): void;
    setAtEnd(atEnd: boolean): void;
    step(direction: "previous" | "next"): boolean;
  }>;
  items: ReadonlyArray<TimelineMinimapItem>;
  historyControls?: MessagesTimelineHistoryControls | undefined;
  stripMap: Map<string, HTMLSpanElement>;
  onWheel: (event: WheelEvent) => void;
  onSelect: (item: TimelineMinimapItem) => void;
  onRestoreFocus: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  // Owned here, not by the timeline, so scroll and streaming re-render only the minimap.
  const [currentIndex, setCurrentIndex] = useState<number | null>(null);
  const [atEnd, setAtEnd] = useState(false);
  const previousButtonRef = useRef<HTMLButtonElement>(null);
  const railButtonRef = useRef<HTMLButtonElement>(null);
  const attachHistoryButton = (node: HTMLButtonElement | null) => {
    if (!node) return;
    return () => {
      if (document.activeElement !== node || !node.matches(":focus-visible")) return;
      queueMicrotask(() => {
        if (node.isConnected || document.activeElement !== document.body) return;
        const previous = previousButtonRef.current;
        const rail = railButtonRef.current;
        if (previous && !previous.disabled) previous.focus({ preventScroll: true });
        else if (rail && !rail.hidden) rail.focus({ preventScroll: true });
        else onRestoreFocus();
      });
    };
  };
  const wheelTargetRef = (node: HTMLDivElement | null) => {
    if (!node) return;
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  };

  const [railHeight, setRailHeight] = useState(0);
  const railRef = (node: HTMLDivElement | null) => {
    if (!node) return;
    setRailHeight(node.getBoundingClientRect().height);
    return observeResize(node, ([entry]) => {
      if (entry) setRailHeight(entry.contentRect.height);
    });
  };

  const pressedOnStripRef = useRef(false);
  const [passThrough, setPassThrough] = useState(false);

  const resolvedActiveIndex =
    activeIndex !== null && activeIndex < items.length ? activeIndex : null;
  const activeItem = resolveTimelineMinimapPreview(
    resolvedActiveIndex === null ? null : (items[resolvedActiveIndex] ?? null),
  );
  const navigationInteractive =
    resolveTimelineMinimapNavigationInteractive(hitStripWidth) && !passThrough;
  const activeTopPercent =
    resolvedActiveIndex === null
      ? 0
      : resolveTimelineMinimapTopPercent(resolvedActiveIndex, items.length);
  const resolvedCurrentIndex =
    currentIndex !== null && currentIndex >= 0 && currentIndex < items.length ? currentIndex : null;
  const previousItem =
    resolvedCurrentIndex === null ? null : (items[resolvedCurrentIndex - 1] ?? null);
  const nextItem =
    resolvedCurrentIndex === null || atEnd ? null : (items[resolvedCurrentIndex + 1] ?? null);
  useImperativeHandle(ref, () => ({
    setCurrentIndex,
    setAtEnd,
    step: (direction) => {
      const item = direction === "previous" ? previousItem : nextItem;
      if (item) onSelect(item);
      return item !== null;
    },
  }));

  // A rail too short for every item groups neighbours onto one strip; the pointer and
  // keyboard still resolve single items.
  const markCount = resolveTimelineMinimapMarkCount(items.length, railHeight);
  const marks: TimelineMinimapItem[][] = Array.from({ length: markCount }, () => []);
  for (const [index, item] of items.entries()) {
    marks[resolveTimelineMinimapMarkIndex(index, items.length, markCount)]?.push(item);
  }
  const activeMarkIndex =
    resolvedActiveIndex === null
      ? null
      : resolveTimelineMinimapMarkIndex(resolvedActiveIndex, items.length, markCount);

  const resolveActiveIndexFromPointer = (event: MouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return resolveTimelineMinimapIndexFromPointer({
      itemCount: items.length,
      railTop: rect.top,
      railHeight: rect.height,
      pointerY: event.clientY,
    });
  };

  const updateActiveIndexFromPointer = (event: MouseEvent<HTMLElement>) => {
    const nextIndex = resolveActiveIndexFromPointer(event);
    setActiveIndex(nextIndex);
  };

  const moveActiveIndex = (delta: number) => {
    setActiveIndex((current) => {
      const base = current ?? resolvedCurrentIndex ?? 0;
      return Math.max(0, Math.min(items.length - 1, base + delta));
    });
  };

  const canLoadEarlier = historyControls?.hasMoreHistory === true;
  const historyLoading = canLoadEarlier && historyControls.loading;
  const historyError =
    canLoadEarlier && historyControls.error !== null
      ? threadErrorText(historyControls.error, messages)
      : null;
  if (items.length < TIMELINE_MINIMAP_MIN_ITEMS && !canLoadEarlier) {
    return null;
  }
  const navigationClass = cn(
    "absolute left-1 z-10 flex -translate-x-1/2 flex-col items-center gap-1 opacity-0 transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100",
    navigationInteractive
      ? "pointer-events-auto group-hover/minimap:opacity-100 group-focus-within/minimap:opacity-100"
      : "pointer-events-none",
  );

  return (
    <div
      className={cn(
        "group/minimap pointer-events-none absolute bottom-0 left-0 top-[calc(-1*var(--chat-header-height,0px))] z-40 w-18",
        hasPersistentGutter
          ? "opacity-100"
          : "hidden opacity-0 transition-opacity duration-150 hover:opacity-100 focus-within:opacity-100 [@media(pointer:fine)]:block",
      )}
      data-testid="timeline-minimap"
      data-persistent-gutter={hasPersistentGutter ? "true" : "false"}
      ref={wheelTargetRef}
    >
      <div className="relative h-full w-full select-none">
        <div
          className={cn(
            "absolute top-1/2 -translate-y-1/2",
            hitStripWidth > 0 && !passThrough ? "pointer-events-auto" : "pointer-events-none",
          )}
          ref={railRef}
          onMouseDown={(event) => {
            if (pressedOnStripRef.current) return;
            pressedOnStripRef.current = true;
            onMouseButtonsReleased(event.currentTarget, () => {
              pressedOnStripRef.current = false;
            });
          }}
          onMouseMove={(event) => {
            if (event.buttons === 0 || pressedOnStripRef.current || passThrough) return;
            setPassThrough(true);
            onMouseButtonsReleased(event.currentTarget, () => setPassThrough(false));
          }}
          style={{
            height: resolveTimelineMinimapHeightStyle(items.length),
            left: hitStripLeft,
            width: hitStripWidth,
          }}
        >
          <div className={cn(navigationClass, "bottom-[calc(100%+6px)]")}>
            {canLoadEarlier ? (
              <TimelineMinimapButton
                label={gt`Load earlier turns`}
                icon={historyLoading ? LoaderCircleIcon : ChevronsUpIcon}
                buttonRef={attachHistoryButton}
                loading={historyLoading}
                tooltip={
                  historyLoading ? gt`Loading earlier turns…` : historyError ? null : undefined
                }
                onClick={() => historyControls.onLoadEarlier()}
              />
            ) : null}
            {historyError !== null && !historyLoading ? (
              <p
                aria-hidden="true"
                className="pointer-events-none absolute left-full top-0 ml-1 w-max max-w-64 rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md"
              >
                {historyError}
              </p>
            ) : null}
            <TimelineMinimapButton
              label={gt`Previous turn`}
              icon={ChevronUpIcon}
              buttonRef={previousButtonRef}
              disabled={previousItem === null}
              onClick={() => {
                if (previousItem) onSelect(previousItem);
              }}
            />
          </div>
          <button
            ref={railButtonRef}
            hidden={items.length === 0}
            aria-label={gt`Jump to message: ${{ text: activeItem?.userText ?? gt`User message` }}`}
            className="absolute inset-y-0 left-0 w-full cursor-pointer bg-transparent before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
            onBlur={() => setActiveIndex(null)}
            onClick={(event) => {
              const withoutPointer = event.detail === 0;
              const nextIndex = withoutPointer
                ? (resolvedActiveIndex ?? resolvedCurrentIndex ?? 0)
                : resolveActiveIndexFromPointer(event);
              const selectedItem = nextIndex === null ? null : (items[nextIndex] ?? null);
              if (selectedItem) {
                onSelect(selectedItem);
              }
              if (!withoutPointer) event.currentTarget.blur();
            }}
            onFocus={() => setActiveIndex((current) => current ?? resolvedCurrentIndex ?? 0)}
            // Capture so Escape dismisses the preview before embedded side-chat bubble listeners.
            onKeyDownCapture={(event) => {
              if (event.key !== "Escape" || activeItem === null || event.defaultPrevented) return;
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              event.preventDefault();
              event.stopPropagation();
              setActiveIndex(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                moveActiveIndex(1);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                moveActiveIndex(-1);
              } else if (event.key === "Home") {
                event.preventDefault();
                setActiveIndex(0);
              } else if (event.key === "End") {
                event.preventDefault();
                setActiveIndex(items.length - 1);
              }
            }}
            onMouseLeave={() => setActiveIndex(null)}
            onMouseMove={(event) => {
              if (event.buttons !== 0 && !pressedOnStripRef.current) return;
              updateActiveIndexFromPointer(event);
            }}
            onMouseDown={(event) => event.preventDefault()}
            type="button"
          >
            {marks.map((markItems, index) => {
              const top = `${resolveTimelineMinimapTopPercent(index, markCount)}%`;
              const activeDistance =
                activeMarkIndex === null ? null : Math.abs(index - activeMarkIndex);
              return (
                // Compositor-friendly on purpose: in-view state and the hover
                // fisheye animate constantly (every scroll tick and streaming
                // update flips a band of strips), so the strip animates only
                // transform and opacity.
                <span
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute left-0 h-0.5 w-6 origin-left -translate-y-1/2 rounded-full transition-transform duration-150 after:absolute after:inset-0 after:rounded-full after:bg-foreground/55 after:opacity-0 after:transition-opacity after:duration-150 data-[in-view=true]:after:opacity-100",
                    activeDistance === 0 ? "bg-muted-foreground/60" : "bg-muted-foreground/25",
                    activeDistance === 0
                      ? "scale-x-100"
                      : activeDistance === 1
                        ? "scale-x-[0.667]"
                        : activeDistance === 2
                          ? "scale-x-[0.417]"
                          : "scale-x-[0.333]",
                  )}
                  data-in-view="false"
                  data-minimap-strip
                  key={markItems[0]?.id ?? index}
                  ref={(node) => {
                    if (!node) return;
                    for (const item of markItems) stripMap.set(item.id, node);
                    return () => {
                      for (const item of markItems) {
                        if (stripMap.get(item.id) === node) stripMap.delete(item.id);
                      }
                    };
                  }}
                  style={{ top }}
                />
              );
            })}
            {activeItem ? (
              // Display-only: it overlaps the message column, and the strip keeps tracking beneath it.
              <span
                className="pointer-events-none absolute left-8 w-80 -translate-y-1/2"
                style={{ top: `${activeTopPercent}%` }}
              >
                <span className="dropdown-glass block rounded-xl p-3 text-left text-popover-foreground shadow-xl shadow-black/25">
                  <span className="block max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-sm font-medium leading-5">
                    {activeItem.userText ?? <T>User message</T>}
                  </span>
                  {activeItem.assistantText ? (
                    <span
                      className="mt-1 max-h-[3.75rem] overflow-hidden text-muted-foreground text-sm leading-5"
                      style={{
                        display: "-webkit-box",
                        WebkitBoxOrient: "vertical",
                        WebkitLineClamp: 3,
                      }}
                    >
                      {activeItem.assistantText}
                    </span>
                  ) : null}
                </span>
              </span>
            ) : null}
          </button>
          <div className={cn(navigationClass, "top-[calc(100%+6px)]")}>
            <TimelineMinimapButton
              label={gt`Next turn`}
              icon={ChevronDownIcon}
              tooltipSide="bottom"
              disabled={nextItem === null}
              onClick={() => {
                if (nextItem) onSelect(nextItem);
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

function TimelineMinimapButton({
  label,
  icon: Icon,
  tooltip,
  tooltipSide = "right",
  loading = false,
  disabled,
  buttonRef,
  onClick,
}: {
  label: string;
  icon: LucideIcon;
  tooltip?: string | null | undefined;
  tooltipSide?: "right" | "bottom";
  loading?: boolean;
  disabled?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>
        <Button
          aria-label={label}
          aria-busy={loading || undefined}
          aria-disabled={loading || undefined}
          disabled={disabled}
          ref={buttonRef}
          onClick={loading ? undefined : onClick}
          size="icon-micro"
          type="button"
          variant="ghost-muted"
        >
          <Icon
            className={cn("size-4 text-foreground/90", loading && "motion-safe:animate-spin")}
          />
        </Button>
      </TooltipTrigger>
      {tooltip === null ? null : <TooltipPopup side={tooltipSide}>{tooltip ?? label}</TooltipPopup>}
    </Tooltip>
  );
}
