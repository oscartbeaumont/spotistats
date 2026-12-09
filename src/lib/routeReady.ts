/**
 * A one-shot "the routed page has actually rendered" signal.
 *
 * A client navigation swaps the current page for the route's lazy-loading
 * skeleton. If a View Transition snapshots that state, the incoming frame is a
 * skeleton (or the previous page again), and the real content only appears
 * after the transition has already finished: the blank-frame glitch.
 *
 * The layout wraps the resolved route in a tiny marker that calls
 * {@link markRouteReady} when it mounts. The link interceptor calls
 * {@link resetRouteReady} before navigating and awaits {@link whenRouteReady}
 * inside the transition's update callback, so the browser holds the old page
 * snapshot until the new page exists and only then captures the incoming
 * frame. The timeout is a fallback, never the expected path.
 */

/** How long a transition may wait for a page before settling on what it has. */
export const ROUTE_READY_TIMEOUT_MS = 1_200;

let ready = false;
let waiters: Array<() => void> = [];

/** Arms the signal for a navigation. Call before the route update starts. */
export function resetRouteReady(): void {
  ready = false;
}

/** Records that the routed page has rendered. */
export function markRouteReady(): void {
  if (ready) return;

  ready = true;

  const pending = waiters;
  waiters = [];

  for (const resolve of pending) resolve();
}

/**
 * Resolves once the routed page has rendered, or after `timeoutMs` so a route
 * that never reports back (an unexpected router path) can only delay a
 * navigation, never strand it.
 */
export function whenRouteReady(
  timeoutMs: number = ROUTE_READY_TIMEOUT_MS,
): Promise<void> {
  if (ready) return Promise.resolve();

  return new Promise<void>((resolve) => {
    let settled = false;

    const finish = () => {
      if (settled) return;

      settled = true;
      clearTimeout(timer);

      const index = waiters.indexOf(finish);

      if (index !== -1) waiters.splice(index, 1);

      resolve();
    };

    const timer = setTimeout(finish, timeoutMs);

    waiters.push(finish);
  });
}
