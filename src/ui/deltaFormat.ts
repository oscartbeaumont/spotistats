export type DeltaDirection = "up" | "down" | "flat";

/** Which way a change went, for a chip's colour and arrow. */
export function deltaDirection(change: number): DeltaDirection {
  if (!Number.isFinite(change) || change === 0) return "flat";

  return change > 0 ? "up" : "down";
}

/**
 * A percentage chip's text, like `+12.4%` or `−3.0%`.
 *
 * The minus is the typographic one: a hyphen next to a tabular figure reads as
 * a dash between two numbers.
 */
export function formatDelta(percent: number, fractionDigits = 1): string {
  if (!Number.isFinite(percent) || percent === 0) return `0%`;

  const sign = percent > 0 ? "+" : "−";

  return `${sign}${Math.abs(percent).toFixed(fractionDigits)}%`;
}
