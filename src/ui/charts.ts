/**
 * Bar and sparkline geometry.
 *
 * The components set each bar's height from these percentages and let CSS
 * animate `scaleY`, so only the target height changes when a range does.
 */

/** The largest value, ignoring negatives and non-finite numbers. */
function peak(values: readonly number[]): number {
  return values.reduce((max, value) => (Number.isFinite(value) && value > 0 ? Math.max(max, value) : max), 0);
}

/** Each value as a percentage of the largest, so the tallest bar is 100. */
export function barPercents(values: readonly number[]): number[] {
  const max = peak(values);

  if (max === 0) return values.map(() => 0);

  return values.map((value) =>
    Number.isFinite(value) && value > 0 ? (value / max) * 100 : 0,
  );
}

/** A current and previous period pair, scaled against the larger of the two. */
export interface BarPair {
  readonly current: number;
  readonly previous: number;
}

export function barPairs(
  current: readonly number[],
  previous: readonly number[],
): BarPair[] {
  const length = Math.max(current.length, previous.length);
  const currentPercent = barPercents(current);
  const previousPercent = barPercents(previous);

  return Array.from({ length }, (_, index) => ({
    current: currentPercent[index] ?? 0,
    previous: previousPercent[index] ?? 0,
  }));
}
