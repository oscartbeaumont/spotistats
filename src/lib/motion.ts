import { animate } from "motion";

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
