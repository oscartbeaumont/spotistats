export type ViewTransitionDirection = "forward" | "backward";

/**
 * Which transition this is. The kind scopes the CSS: a page change animates
 * the routed page beneath stationary app chrome (DESIGN.md → Motion). It stays
 * a named union because the stylesheet keys its rules on `data-vt`.
 */
export type ViewTransitionKind = "page";

const reducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/**
 * Progressive enhancement for SPA state changes. Unsupported browsers and
 * reduced-motion users still get the update, just without spatial movement.
 *
 * The kind and direction are published as `data-vt` on the document element
 * rather than through `startViewTransition`'s `types`: the callback form is
 * the one every implementation supports, and passing the options object to a
 * browser that only accepts a callback would skip the update entirely.
 */
export function runViewTransition(
  update: () => void | Promise<void>,
  direction: ViewTransitionDirection,
  kind: ViewTransitionKind = "page",
) {
  if (typeof document === "undefined") {
    void update();

    return null;
  }

  const root = document.documentElement;

  // A navigation can land during the first document load's staggered entrance.
  // If the marker is still on <html>, the incoming page's sections are still
  // mid-animation and the snapshot would capture that frame; drop it first.
  root.removeAttribute("data-page-enter");

  if (
    typeof document.startViewTransition !== "function" ||
    reducedMotion()
  ) {
    void update();

    return null;
  }

  const attribute = `${kind}-${direction}`;

  root.dataset["vt"] = attribute;

  try {
    const transition = document.startViewTransition(update);

    void transition.finished.finally(() => {
      if (root.dataset["vt"] === attribute) delete root.dataset["vt"];
    });

    return transition;
  } catch {
    // Never let an optional animation strand the navigation update.
    delete root.dataset["vt"];
    void update();

    return null;
  }
}
