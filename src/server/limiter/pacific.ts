/**
 * Pacific-time arithmetic for the YouTube daily quota.
 *
 * YouTube resets its unit budget at midnight in California, which is a wall
 * clock that shifts twice a year. The quota state stores the instant of the
 * next reset, so a Durable Object that hibernates across a DST change still
 * resets at the right moment instead of 23 or 25 hours later.
 */

export const PACIFIC_TIME_ZONE = "America/Los_Angeles";

/** The formatter is reused: constructing one is the expensive part. */
const formatter = new Intl.DateTimeFormat("en-US", {
  timeZone: PACIFIC_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

interface WallClock {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  readonly second: number;
}

const wallClock = (ms: number): WallClock => {
  const parts = new Map<string, string>();

  for (const part of formatter.formatToParts(new Date(ms))) {
    if (part.type !== "literal") parts.set(part.type, part.value);
  }

  return {
    year: Number(parts.get("year")),
    month: Number(parts.get("month")),
    day: Number(parts.get("day")),
    hour: Number(parts.get("hour")),
    minute: Number(parts.get("minute")),
    second: Number(parts.get("second")),
  };
};

/**
 * How far Pacific wall time is ahead of UTC at an instant, in milliseconds.
 * Negative, because California is behind UTC. The formatter only reports whole
 * seconds, so the instant is floored to the same precision.
 */
const offsetMs = (ms: number): number => {
  const wall = wallClock(ms);

  return (
    Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second) -
    Math.floor(ms / 1000) * 1000
  );
};

/**
 * The UTC instant of a Pacific wall-clock time.
 *
 * The offset depends on the instant being solved for, so it is applied as a
 * fixed point: the first guess uses the offset at the naive timestamp, and two
 * corrections settle it across a DST boundary. Midnight always exists in
 * Pacific time (the clocks change at 02:00), so there is no skipped instant.
 */
const instantOfWallClock = (wall: WallClock): number => {
  const naive = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
    wall.second,
  );
  const firstGuess = naive - offsetMs(naive);
  const secondGuess = naive - offsetMs(firstGuess);

  return naive - offsetMs(secondGuess);
};

/** The first instant of the Pacific day after the one containing `nowMs`. */
export const nextPacificMidnightMs = (nowMs: number): number => {
  const wall = wallClock(nowMs);

  return instantOfWallClock({
    year: wall.year,
    month: wall.month,
    // `Date.UTC` rolls a day past the end of the month into the next month,
    // which is what makes month and year boundaries free here.
    day: wall.day + 1,
    hour: 0,
    minute: 0,
    second: 0,
  });
};