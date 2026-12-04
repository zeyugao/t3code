const ARROW_DEAD_ZONE = 18;
const AXIS_SWITCH_MARGIN = 6;
const FIRST_REPEAT_DELAY_MS = 500;
const REPEAT_INTERVAL_MS = 100;

export const TERMINAL_ARROW_KEYS = {
  up: "\u001b[A",
  down: "\u001b[B",
  left: "\u001b[D",
  right: "\u001b[C",
};

export type TerminalArrowDirection = keyof typeof TERMINAL_ARROW_KEYS;

export function terminalArrowDirection(
  x: number,
  y: number,
  previous: TerminalArrowDirection | null = null,
): TerminalArrowDirection | null {
  "worklet";
  if (Math.hypot(x, y) < ARROW_DEAD_ZONE) return null;
  const horizontalMargin = previous === "left" || previous === "right" ? AXIS_SWITCH_MARGIN : 0;
  const verticalMargin = previous === "up" || previous === "down" ? AXIS_SWITCH_MARGIN : 0;
  if (Math.abs(x) + horizontalMargin > Math.abs(y) + verticalMargin) {
    return x < 0 ? "left" : "right";
  }
  return y < 0 ? "up" : "down";
}

export function createTerminalArrowRepeat(send: (direction: TerminalArrowDirection) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return function setDirection(direction: TerminalArrowDirection | null) {
    clearTimeout(timer);
    if (direction === null) return;

    const repeat = () => {
      send(direction);
      timer = setTimeout(repeat, REPEAT_INTERVAL_MS);
    };
    send(direction);
    timer = setTimeout(repeat, FIRST_REPEAT_DELAY_MS);
  };
}
