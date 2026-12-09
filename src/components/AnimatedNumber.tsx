import { createEffect, createSignal } from "solid-js";

import { numberTweenMs, tween } from "~/lib/motion";

/** Counts up once data arrives; static at once for reduced-motion users. */
export function AnimatedNumber(props: {
  value: number;
  format?: (value: number) => string;
}) {
  const [display, setDisplay] = createSignal(0);

  // A plain mirror of the signal: the effect starts from where the number is
  // on screen, and reading the signal itself in an effect callback would be an
  // untracked read that the strict diagnostics reject.
  let shown = 0;
  let first = true;

  createEffect(
    () => props.value,
    (target) => {
      // A range change retargets from the value on screen rather than starting
      // at zero, so the number moves the short way to its new value.
      const from = shown;
      const duration = numberTweenMs(first);

      first = false;

      return tween(
        from,
        target,
        (value) => {
          shown = value;
          setDisplay(value);
        },
        duration,
      );
    },
  );

  return (
    <>
      {props.format
        ? props.format(display())
        : Math.round(display()).toLocaleString()}
    </>
  );
}
