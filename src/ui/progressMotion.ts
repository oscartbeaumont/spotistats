/**
 * Whether a progress bar should ease from its previous value to its next one.
 *
 * A bar's first value is where it already is: a card that mounts halfway
 * through a track must paint at that position rather than sweeping there from
 * zero. A value that moves backwards is also a new position (a new track or a
 * seek), so it lands at once. Only a forward update — the one-second tick, or
 * a poll's small correction — is movement worth animating.
 */
export function shouldEaseProgress(
  previous: number | null,
  next: number,
): previous is number {
  return previous !== null && next > previous;
}
