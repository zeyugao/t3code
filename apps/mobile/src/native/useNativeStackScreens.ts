import { useEffect, useEffectEvent, useState } from "react";

/**
 * The screens to attach to a native stack, bottom first. The stack stays as it is while a screen it
 * needs again is still sliding away: attached mid-slide, that screen counts as dismissed by the
 * user once it has left, and the native stack never pops it again. Null leaves the stack alone.
 */
export function useNativeStackScreens(wanted: ReadonlyArray<string> | null) {
  const [attached, setAttached] = useState(wanted ?? []);
  const [onScreen, setOnScreen] = useState<ReadonlySet<string>>(() => new Set());
  if (
    wanted !== null &&
    !wanted.some((key) => onScreen.has(key) && !attached.includes(key)) &&
    (wanted.length !== attached.length || wanted.some((key, index) => key !== attached[index]))
  )
    setAttached(wanted);
  return {
    attached,
    onScreen,
    onWillAppear: (key: string) =>
      setOnScreen((current) => (current.has(key) ? current : new Set(current).add(key))),
    /** The screen disappeared, left the stack or unmounted. */
    onGone: (key: string) =>
      setOnScreen((current) =>
        current.has(key) ? new Set([...current].filter((other) => other !== key)) : current,
      ),
  };
}

/** An unmounted screen reports nothing more, so it would count as on screen for good. */
export function useGoneOnUnmount(onGone: (() => void) | undefined) {
  const gone = useEffectEvent(() => onGone?.());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports the native screen's unmount to the stack that tracks it
  useEffect(() => () => gone(), []);
}
