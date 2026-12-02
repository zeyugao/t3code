import { resolveTimelineMinimapPreview, type TimelineMinimapItem } from "./timelineMinimapItems";
import {
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type Ref,
  type SyntheticEvent,
} from "react";
import { createPortal } from "react-dom";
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

type MinimapControl = "rail" | "history" | "previous" | "next";

export function TimelineMinimap({
  ref,
  scrollNode,
  hasPersistentGutter,
  hitStrip: { left: hitStripLeft, width: hitStripWidth },
  items,
  historyControls,
  stripMap,
  onSelect,
  onRestoreFocus,
}: {
  scrollNode: HTMLElement;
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
  // The painted layer is not a descendant of the hit targets, so CSS :hover and :focus can't reach it.
  const [hoveredControl, setHoveredControl] = useState<MinimapControl | null>(null);
  const [focus, setFocus] = useState<{ control: MinimapControl; visible: boolean } | null>(null);
  const trackControl = (control: MinimapControl) => {
    const updateFocus = (event: SyntheticEvent<HTMLElement>) =>
      setFocus({
        control,
        visible: event.currentTarget.matches(":focus-visible, :has(:focus-visible)"),
      });
    return {
      onMouseEnter: () => setHoveredControl(control),
      onMouseLeave: () => setHoveredControl(null),
      onFocus: updateFocus,
      // A key press makes a mouse-focused control :focus-visible without another focus event.
      onKeyDown: updateFocus,
      onBlur: () => setFocus(null),
    };
  };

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
  const canLoadEarlier = historyControls?.hasMoreHistory === true;
  const historyLoading = canLoadEarlier && historyControls.loading;
  const historyError =
    canLoadEarlier && !historyLoading && historyControls.error !== null
      ? threadErrorText(historyControls.error, messages)
      : null;
  // A removed button reports neither a blur nor a mouse leave.
  if (hoveredControl === "history" && !canLoadEarlier) setHoveredControl(null);
  // A focused button that becomes disabled loses focus without a blur event.
  if (
    (focus?.control === "history" && !canLoadEarlier) ||
    (focus?.control === "previous" && previousItem === null) ||
    (focus?.control === "next" && nextItem === null)
  ) {
    setFocus(null);
  }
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

  if (items.length < TIMELINE_MINIMAP_MIN_ITEMS && !canLoadEarlier) {
    return null;
  }

  const railControl = trackControl("rail");
  const navigationShown = navigationInteractive && (hoveredControl !== null || focus !== null);
  const paintedState = (control: MinimapControl) => ({
    hovered: hoveredControl === control,
    focusVisible: focus?.control === control && focus.visible,
  });
  const hitArea = (
    <div
      className={cn(
        "pointer-events-none absolute bottom-0 h-[calc(100cqh+var(--chat-header-height,0px))] w-18",
        // Align to the viewport edge even when the scroller's lane insets differ.
        "left-[calc(50%-50cqw+(var(--chat-lane-inset-end,0px)-var(--chat-lane-inset-start,0px))/2)]",
        !hasPersistentGutter && "hidden [@media(pointer:fine)]:block",
      )}
      data-testid="timeline-minimap"
      data-persistent-gutter={hasPersistentGutter ? "true" : "false"}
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
          <div className={cn(NAVIGATION_CLASS, NAVIGATION_PLACEMENT.previous)}>
            {canLoadEarlier ? (
              <TimelineMinimapNavigationButton
                label={gt`Load earlier turns`}
                tooltip={
                  historyLoading
                    ? gt`Loading earlier turns…`
                    : historyError === null
                      ? gt`Load earlier turns`
                      : null
                }
                tooltipSide="right"
                buttonRef={attachHistoryButton}
                loading={historyLoading}
                controlProps={trackControl("history")}
                interactive={navigationInteractive}
                onClick={() => historyControls.onLoadEarlier()}
              />
            ) : null}
            <TimelineMinimapNavigationButton
              label={gt`Previous turn`}
              tooltipSide={canLoadEarlier ? "right" : "top"}
              buttonRef={previousButtonRef}
              disabled={previousItem === null}
              controlProps={trackControl("previous")}
              interactive={navigationInteractive}
              onClick={() => {
                if (previousItem) onSelect(previousItem);
              }}
            />
          </div>
          <button
            ref={railButtonRef}
            hidden={items.length === 0}
            aria-label={gt`Jump to message: ${{ text: activeItem?.userText ?? gt`User message` }}`}
            className="absolute inset-y-0 left-0 w-full cursor-pointer bg-transparent before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] focus-visible:outline-none"
            onBlur={() => {
              railControl.onBlur();
              setActiveIndex(null);
            }}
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
            onFocus={(event) => {
              railControl.onFocus(event);
              setActiveIndex((current) => current ?? resolvedCurrentIndex ?? 0);
            }}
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
            onMouseEnter={railControl.onMouseEnter}
            onMouseLeave={() => {
              railControl.onMouseLeave();
              setActiveIndex(null);
            }}
            onMouseMove={(event) => {
              if (event.buttons !== 0 && !pressedOnStripRef.current) return;
              updateActiveIndexFromPointer(event);
            }}
            onMouseDown={(event) => event.preventDefault()}
            type="button"
          />
          <div className={cn(NAVIGATION_CLASS, NAVIGATION_PLACEMENT.next)}>
            <TimelineMinimapNavigationButton
              label={gt`Next turn`}
              tooltipSide="bottom"
              disabled={nextItem === null}
              controlProps={trackControl("next")}
              interactive={navigationInteractive}
              onClick={() => {
                if (nextItem) onSelect(nextItem);
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
  return (
    <>
      {createPortal(
        <div
          data-timeline-minimap-portal
          className="pointer-events-none visible sticky bottom-0 z-40 h-0"
        >
          {hitArea}
        </div>,
        scrollNode,
      )}
      {/* Everything visible is painted outside the scroller, or macOS scroll bounce drags it with the messages. */}
      <div
        className={cn(
          "pointer-events-none absolute bottom-0 left-0 top-[calc(-1*var(--chat-header-height,0px))] z-40 select-none",
          !hasPersistentGutter &&
            "hidden transition-opacity duration-150 [@media(pointer:fine)]:block",
          !hasPersistentGutter && hoveredControl === null && focus === null && "opacity-0",
        )}
      >
        <div
          className="absolute top-1/2 -translate-y-1/2"
          style={{
            height: resolveTimelineMinimapHeightStyle(items.length),
            left: hitStripLeft,
          }}
        >
          {focus?.control === "rail" && focus.visible ? (
            <span
              className="absolute inset-y-0 left-0 ring-2 ring-inset ring-ring/70"
              style={{ width: hitStripWidth }}
            />
          ) : null}
          <div
            aria-hidden="true"
            className={cn(
              NAVIGATION_CLASS,
              NAVIGATION_PLACEMENT.previous,
              "transition-opacity duration-150",
              !navigationShown && "opacity-0",
            )}
          >
            {canLoadEarlier ? (
              <TimelineMinimapNavigationIcon
                icon={historyLoading ? LoaderCircleIcon : ChevronsUpIcon}
                loading={historyLoading}
                {...paintedState("history")}
              />
            ) : null}
            {historyError === null ? null : (
              <p className="absolute left-full top-0 ml-1 w-max max-w-64 rounded-md border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md">
                {historyError}
              </p>
            )}
            <TimelineMinimapNavigationIcon
              icon={ChevronUpIcon}
              disabled={previousItem === null}
              {...paintedState("previous")}
            />
          </div>
          <div
            aria-hidden="true"
            className={cn(
              NAVIGATION_CLASS,
              NAVIGATION_PLACEMENT.next,
              "transition-opacity duration-150",
              !navigationShown && "opacity-0",
            )}
          >
            <TimelineMinimapNavigationIcon
              icon={ChevronDownIcon}
              disabled={nextItem === null}
              {...paintedState("next")}
            />
          </div>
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
              className="absolute left-8 w-80 -translate-y-1/2"
              style={{ top: `${activeTopPercent}%` }}
            >
              <span className="dropdown-glass block rounded-xl p-3 text-left text-popover-foreground shadow-xl shadow-black/25">
                <span
                  dir="auto"
                  className="block max-w-full truncate text-sm font-medium leading-5"
                >
                  {activeItem.userText ?? <T>User message</T>}
                </span>
                {activeItem.assistantText ? (
                  <span
                    dir="auto"
                    className="mt-1 line-clamp-3 max-h-[3.75rem] text-muted-foreground text-sm leading-5"
                  >
                    {activeItem.assistantText}
                  </span>
                ) : null}
              </span>
            </span>
          ) : null}
        </div>
      </div>
    </>
  );
}

const NAVIGATION_CLASS = "absolute left-1 z-10 flex -translate-x-1/2 flex-col items-center gap-1";
const NAVIGATION_PLACEMENT = {
  previous: "bottom-[calc(100%+6px)]",
  next: "top-[calc(100%+6px)]",
};

/** The invisible hit target; `TimelineMinimapNavigationIcon` paints it. */
function TimelineMinimapNavigationButton({
  label,
  tooltip = label,
  tooltipSide,
  loading = false,
  disabled = false,
  interactive,
  controlProps,
  buttonRef,
  onClick,
}: {
  label: string;
  tooltip?: string | null;
  tooltipSide: "top" | "right" | "bottom";
  loading?: boolean;
  disabled?: boolean;
  interactive: boolean;
  controlProps: ComponentProps<"span">;
  buttonRef?: Ref<HTMLButtonElement>;
  onClick: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            {...controlProps}
            className={cn(
              "inline-flex opacity-0",
              interactive ? "pointer-events-auto" : "pointer-events-none",
            )}
          />
        }
      >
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
        />
      </TooltipTrigger>
      {tooltip === null ? null : <TooltipPopup side={tooltipSide}>{tooltip}</TooltipPopup>}
    </Tooltip>
  );
}

function TimelineMinimapNavigationIcon({
  icon: Icon,
  loading = false,
  disabled = false,
  hovered,
  focusVisible,
}: {
  icon: LucideIcon;
  loading?: boolean;
  disabled?: boolean;
  hovered: boolean;
  focusVisible: boolean;
}) {
  return (
    <span
      className={cn("inline-flex rounded-sm", focusVisible && "ring-2 ring-inset ring-ring")}
      data-minimap-navigation-icon
    >
      <Button
        aria-disabled={disabled}
        data-pressed={hovered && !disabled ? "" : undefined}
        render={<span />}
        size="icon-micro"
        variant="ghost-muted"
      >
        <Icon className={cn("size-4 text-foreground/90", loading && "motion-safe:animate-spin")} />
      </Button>
    </span>
  );
}
