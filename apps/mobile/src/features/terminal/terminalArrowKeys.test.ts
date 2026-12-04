import { expect, it, vi } from "vite-plus/test";
import {
  createTerminalArrowRepeat,
  terminalArrowDirection,
  TERMINAL_ARROW_KEYS,
} from "./terminalArrowKeys";

it.each([
  [0, -30, "\u001b[A"],
  [5, 25, "\u001b[B"],
  [-26, 20, "\u001b[D"],
  [30, -15, "\u001b[C"],
  [9, -7, null],
])("resolves drag (%s, %s) into terminal input", (x, y, expected) => {
  const direction = terminalArrowDirection(x, y);
  expect(direction === null ? null : TERMINAL_ARROW_KEYS[direction]).toBe(expected);
});

it("repeats a held direction and stops when the drag recenters or ends", () => {
  vi.useFakeTimers();
  try {
    const send = vi.fn();
    const setDirection = createTerminalArrowRepeat(send);

    setDirection("up");
    vi.advanceTimersByTime(499);
    expect(send.mock.calls).toEqual([["up"]]);
    vi.advanceTimersByTime(101);
    expect(send.mock.calls).toEqual([["up"], ["up"], ["up"]]);

    setDirection("left");
    vi.advanceTimersByTime(400);
    expect(send.mock.calls).toEqual([["up"], ["up"], ["up"], ["left"]]);

    setDirection(null);
    vi.advanceTimersByTime(1000);
    expect(send).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps the current direction through diagonal drift until the drag changes axis", () => {
  expect(terminalArrowDirection(24, -25, "right")).toBe("right");
  expect(terminalArrowDirection(25, -24, "up")).toBe("up");
  expect(terminalArrowDirection(24, -31, "right")).toBe("up");
  expect(terminalArrowDirection(31, -24, "up")).toBe("right");
});
