import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef } from "react";
import { AppState, type AccessibilityActionEvent } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { useSharedValue } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { ComposerToolbarButton } from "../../components/ComposerToolbar";
import {
  createTerminalArrowRepeat,
  terminalArrowDirection,
  TERMINAL_ARROW_KEYS,
  type TerminalArrowDirection,
} from "./terminalArrowKeys";

export function TerminalArrowKey({ onSend }: { readonly onSend: (data: string) => void }) {
  const gt = useGT();
  const origin = useSharedValue({ x: 0, y: 0 });
  const direction = useSharedValue<TerminalArrowDirection | null>(null);
  const sendArrow = useEffectEvent((selected: TerminalArrowDirection) => {
    onSend(TERMINAL_ARROW_KEYS[selected]);
  });
  const repeatRef = useRef<ReturnType<typeof createTerminalArrowRepeat> | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the repeat timer on backgrounding or unmount
  useEffect(() => {
    const repeat = createTerminalArrowRepeat(sendArrow);
    repeatRef.current = repeat;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") repeat(null);
    });
    return () => {
      repeatRef.current = null;
      subscription.remove();
      repeat(null);
    };
  }, []);

  const setDirection = (selected: TerminalArrowDirection | null) => {
    if (selected === null || AppState.currentState === "active") repeatRef.current?.(selected);
  };

  const updateDirection = ({ absoluteX, absoluteY }: { absoluteX: number; absoluteY: number }) => {
    "worklet";
    const start = origin.get();
    const previous = direction.get();
    const next = terminalArrowDirection(absoluteX - start.x, absoluteY - start.y, previous);
    if (next === previous) return;
    direction.set(next);
    scheduleOnRN(setDirection, next);
  };

  const pan = usePanGesture({
    minDistance: 8,
    maxPointers: 1,
    onBegin: ({ absoluteX, absoluteY }) => {
      origin.set({ x: absoluteX, y: absoluteY });
    },
    onActivate: updateDirection,
    onUpdate: updateDirection,
    onFinalize: () => {
      direction.set(null);
      scheduleOnRN(setDirection, null);
    },
  });

  const handleAccessibilityAction = ({ nativeEvent }: AccessibilityActionEvent) => {
    const action = nativeEvent.actionName;
    if (action === "up" || action === "down" || action === "left" || action === "right") {
      onSend(TERMINAL_ARROW_KEYS[action]);
    }
  };

  return (
    <GestureDetector gesture={pan}>
      <ComposerToolbarButton
        accessibilityLabel={gt("Arrow keys")}
        accessibilityActions={[
          { name: "up", label: gt("Up arrow") },
          { name: "down", label: gt("Down arrow") },
          { name: "left", label: gt("Left arrow") },
          { name: "right", label: gt("Right arrow") },
        ]}
        onAccessibilityAction={handleAccessibilityAction}
        icon="arrow.up.and.down.and.arrow.left.and.right"
        showChevron={false}
      />
    </GestureDetector>
  );
}
