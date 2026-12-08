import { animate } from "motion";

/** The design system's easing, for the Web Animations calls below. */
const easeOut = "cubic-bezier(0.2, 0.8, 0.2, 1)";

/**
 * Motion helpers that respect the operating system's reduced-motion setting.
 *
 * The stylesheet already disables CSS animations for these users, but an
 * explicit `behavior: "smooth"` passed to `scrollIntoView` is JavaScript's to
 * honour and the stylesheet cannot override it.
 */
export function prefersReducedMotion(): boolean {
  // Pages are server-rendered before hydration, so there may be no window.
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }

  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** The behaviour to give `scrollIntoView` or `scrollTo`. */
export function scrollBehavior(): ScrollBehavior {
  return prefersReducedMotion() ? "auto" : "smooth";
}

/** The motion tokens from DESIGN.md, in milliseconds. */
export const motionTokens = {
  press: 100,
  hover: 160,
  enter: 280,
  page: 320,
  chart: 600,
  stagger: 40,
} as const;

/** How long an animated number runs, from DESIGN.md -> Motion -> Numbers. */
export const numberTweenDurations = { first: 900, retarget: 300 } as const;

/**
 * The duration for a value tween: the first count-up from zero reads as a
 * reveal and can take its time, while a range change moves the short way and
 * must feel immediate.
 */
export function numberTweenMs(first: boolean): number {
  return first ? numberTweenDurations.first : numberTweenDurations.retarget;
}

/**
 * The entrance delay for the nth sibling.
 *
 * The stylesheet reads `--i` and multiplies it by `--stagger`; returning the
 * index keeps the step in one place.
 */
export function stagger(index: number): number {
  return Math.max(0, Math.floor(index)) * motionTokens.stagger;
}

/** The inline style that staggers an `.enter` element. */
export function staggerStyle(index: number) {
  return { "--i": Math.max(0, Math.floor(index)) };
}

/**
 * Springs a set of elements in, for an outcome that arrives all at once (the
 * job's result tiles). Reduced-motion users and the server get the final state.
 *
 * Returns a cancel function so a page teardown stops an in-flight spring.
 */
export function springIn(
  elements: readonly HTMLElement[],
  delayStepMs = 50,
): () => void {
  if (
    typeof window === "undefined" ||
    prefersReducedMotion() ||
    elements.length === 0
  ) {
    return () => undefined;
  }

  const controls = elements.map((element, index) =>
    animate(
      element,
      { scale: [0.96, 1], opacity: [0, 1] },
      {
        type: "spring",
        stiffness: 420,
        damping: 30,
        delay: (index * delayStepMs) / 1000,
      },
    ),
  );

  return () => {
    for (const control of controls) control.stop();
  };
}

/**
 * Tween a number with Motion, for values CSS cannot animate (a tile value that
 * has to stay interruptible). Returns a cancel function.
 *
 * Reduced-motion users and the server jump straight to the target instead.
 */
export function tween(
  from: number,
  to: number,
  onUpdate: (value: number) => void,
  durationMs: number = motionTokens.enter,
): () => void {
  if (typeof window === "undefined" || prefersReducedMotion()) {
    onUpdate(to);

    return () => undefined;
  }

  const controls = animate(from, to, {
    duration: durationMs / 1000,
    ease: [0.2, 0.8, 0.2, 1],
    onUpdate,
  });

  return () => controls.stop();
}

/**
 * How far a bar has to be squashed to look as tall as it did before a range
 * change, so the change can animate as a transform instead of a height.
 *
 * `null` means there is nothing worth animating: a bar that was empty grows
 * from the baseline (the CSS entrance handles that), a bar that stays the same
 * does not move, and a change under half a percent is invisible.
 */
export function retargetScale(
  previousPercent: number,
  nextPercent: number,
): number | null {
  if (!Number.isFinite(previousPercent) || !Number.isFinite(nextPercent)) {
    return null;
  }

  if (previousPercent <= 0 || nextPercent <= 0) return null;

  const scale = previousPercent / nextPercent;

  if (Math.abs(1 - scale) < 0.005) return null;

  // A bar that collapsed from the tallest to a sliver would otherwise start
  // tens of times too tall and loom over the chart while it shrinks.
  return Math.min(4, Math.max(0.05, scale));
}

/**
 * Retargets bars whose heights just changed: each starts at the height it had
 * on screen and animates to its new height with `scaleY`, never with `height`.
 *
 * The caller passes the percentages it drew last time and the ones it is about
 * to draw, so the maths never needs a measurement.
 */
export function retargetBars(
  bars: ReadonlyArray<HTMLElement | undefined>,
  previous: readonly number[],
  next: readonly number[],
  durationMs: number = motionTokens.chart,
): void {
  if (typeof window === "undefined" || prefersReducedMotion()) return;

  bars.forEach((element, index) => {
    if (element === undefined) return;

    const scale = retargetScale(previous[index] ?? 0, next[index] ?? 0);

    if (scale === null) return;

    element.animate(
      [{ transform: `scaleY(${scale})` }, { transform: "scaleY(1)" }],
      { duration: durationMs, easing: easeOut },
    );
  });
}

/** Pulses a bar once, so a new busiest day or hour reads as the change. */
export function pulseOnce(element: HTMLElement, durationMs = 900): void {
  if (prefersReducedMotion()) return;

  element.animate([{ opacity: 1 }, { opacity: 0.55 }, { opacity: 1 }], {
    duration: durationMs,
    easing: "ease-in-out",
  });
}

/**
 * Slides a shared indicator from where it was to where it now sits.
 *
 * The element has already been moved by its owner, so this only plays the
 * difference: a `transform` from the old box to the new one, which the
 * compositor can run without touching layout.
 */
export function flipFrom(
  element: HTMLElement,
  before: Pick<DOMRect, "left" | "top" | "width">,
  after: Pick<DOMRect, "left" | "top" | "width">,
  durationMs: number = motionTokens.hover,
): void {
  if (prefersReducedMotion() || after.width === 0) return;

  const x = before.left - after.left;
  const y = before.top - after.top;
  const scaleX = before.width / after.width;

  if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5 && Math.abs(1 - scaleX) < 0.005) {
    return;
  }

  element.animate(
    [
      { transform: `translate(${x}px, ${y}px) scale(${scaleX}, 1)` },
      { transform: "none" },
    ],
    { duration: durationMs, easing: easeOut },
  );
}

/**
 * Runs a list update and slides the rows that moved back to where they were,
 * so a removed row closes the gap with a transform instead of a jump.
 *
 * Rows are matched by their `data-row-key` attribute, which the list must set.
 * Reduced motion (and a list that is not in the document) just updates.
 */
export function flipRows(
  list: HTMLElement | null,
  update: () => void,
  durationMs: number = motionTokens.hover,
): void {
  if (list === null || typeof window === "undefined" || prefersReducedMotion()) {
    update();

    return;
  }

  const tops = new Map<string, number>();

  for (const row of list.querySelectorAll<HTMLElement>("[data-row-key]")) {
    const key = row.dataset["rowKey"];

    if (key !== undefined) tops.set(key, row.getBoundingClientRect().top);
  }

  update();

  // After the update has written the new layout, before the next paint.
  requestAnimationFrame(() => {
    for (const row of list.querySelectorAll<HTMLElement>("[data-row-key]")) {
      const key = row.dataset["rowKey"];
      const was = key === undefined ? undefined : tops.get(key);

      if (was === undefined) continue;

      const moved = was - row.getBoundingClientRect().top;

      if (Math.abs(moved) < 1) continue;

      row.animate(
        [{ transform: `translateY(${moved}px)` }, { transform: "none" }],
        { duration: durationMs, easing: easeOut },
      );
    }
  });
}

/**
 * The same idea for a fill that grows from the left (a progress bar): the old
 * fraction of the new width, back to the full width it now has.
 */
export function scaleXFrom(
  element: HTMLElement,
  previousPercent: number,
  nextPercent: number,
  durationMs: number = motionTokens.enter,
  easing: "ease-out" | "linear" = "ease-out",
): void {
  if (prefersReducedMotion() || nextPercent <= 0) return;

  const scale = Math.min(1, Math.max(0, previousPercent / nextPercent));

  if (Math.abs(1 - scale) < 0.005) return;

  element.animate(
    [{ transform: `scaleX(${scale})` }, { transform: "scaleX(1)" }],
    {
      duration: durationMs,
      easing: easing === "linear" ? "linear" : easeOut,
    },
  );
}
