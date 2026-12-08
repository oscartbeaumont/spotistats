import { createEffect, createSignal } from "solid-js";

/** Counts up once data arrives; static at once for reduced-motion users. */
export function AnimatedNumber(props: {
  value: number;
  format?: (value: number) => string;
}) {
  const [display, setDisplay] = createSignal(0);

  createEffect(
    () => props.value,
    (target) => {
      const reduced =
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

      if (reduced || target === 0) {
        setDisplay(target);

        return;
      }

      // A range change retargets from the value on screen rather than
      // restarting at zero, so the number moves the short way to its new value.
      const from = display();
      const started = performance.now();
      const duration = 900;
      let frame = 0;

      const step = (now: number) => {
        const progress = Math.min(1, (now - started) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        setDisplay(from + (target - from) * eased);

        if (progress < 1) frame = requestAnimationFrame(step);
      };

      frame = requestAnimationFrame(step);

      return () => cancelAnimationFrame(frame);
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
