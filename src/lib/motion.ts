/**
 * Scroll helpers that respect the operating system's reduced-motion setting.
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
