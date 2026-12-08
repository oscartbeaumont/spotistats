import type { HistoryPlay } from "./services/model";

/**
 * A development-only public profile fixture.
 *
 * The public page is server-rendered, so a browser scenario cannot stub its
 * numbers at the network boundary the way the app pages are stubbed. This
 * writes a deterministic month of plays straight into the throwaway account's
 * UserStore, shaped like the reference (1,734 listens, 83.9 hours, 96 artists,
 * 412 tracks) so the QA screenshots can be compared with the design.
 *
 * It is only reached from `POST /__dev/session` in development and never from
 * a production route.
 */

export const fixturePlayCount = 1734;
export const fixtureArtistCount = 96;
export const fixtureTrackCount = 412;

/** The track length that turns 1,734 plays into 83.9 hours. */
const fixtureDurationMs = 174_187;

const featuredArtists = [
  "Low Season",
  "Mira Vale",
  "Northbound",
  "Soft Static",
  "Paper Satellites",
] as const;

export const fixtureArtists: readonly string[] = [
  ...featuredArtists,
  ...Array.from(
    { length: fixtureArtistCount - featuredArtists.length },
    (_, index) => `Artist ${String(index + 6).padStart(2, "0")}`,
  ),
];

interface FixtureTrack {
  readonly title: string;
  readonly artist: string;
  readonly plays: number;
}

/** The five ranked tracks, then enough filler to reach the 412 distinct. */
const fixtureTracks: readonly FixtureTrack[] = [
  { title: "Neon Hours", artist: "Low Season", plays: 42 },
  { title: "Paper Satellites", artist: "Paper Satellites", plays: 36 },
  { title: "Soft Static", artist: "Soft Static", plays: 30 },
  { title: "Afterimage", artist: "Mira Vale", plays: 24 },
  { title: "Night Bus Home", artist: "Northbound", plays: 18 },
];

const featuredPlayCount = fixtureTracks.reduce(
  (total, track) => total + track.plays,
  0,
);

const fillerTrackCount = fixtureTrackCount - fixtureTracks.length;
const fillerPlays = fixturePlayCount - featuredPlayCount;
const fillerBase = Math.floor(fillerPlays / fillerTrackCount);
const fillerExtra = fillerPlays % fillerTrackCount;

const allTracks: readonly FixtureTrack[] = [
  ...fixtureTracks,
  ...Array.from({ length: fillerTrackCount }, (_, index) => ({
    title: `Track ${String(index + 6).padStart(3, "0")}`,
    // Round-robin so every artist in the fixture appears at least once.
    artist:
      fixtureArtists[(index + featuredArtists.length) % fixtureArtistCount] ??
      "Low Season",
    plays: fillerBase + (index < fillerExtra ? 1 : 0),
  })),
];

/**
 * The fixture's plays, oldest first.
 *
 * All plays sit inside the last 30 days, one every few minutes, so the
 * profile's streak is 30 and the totals are stable across runs. Each track
 * contributes its own count, and the timestamps are spread so the period never
 * depends on how long the QA run takes.
 */
export function publicProfileFixture(now: number): readonly HistoryPlay[] {
  const plays: HistoryPlay[] = [];
  const span = 29 * 86_400_000;
  let index = 0;

  for (const [trackIndex, track] of allTracks.entries()) {
    for (let play = 0; play < track.plays; play += 1) {
      const offset = Math.floor((span * index) / fixturePlayCount);

      plays.push({
        track: {
          service: "spotify",
          id: `qa-track-${trackIndex + 1}`,
          title: track.title,
          artists: [track.artist],
          durationMs: fixtureDurationMs,
        },
        playedAtMs: now - span + offset,
        msPlayed: fixtureDurationMs,
        precision: "exact",
        sourcePlayId: `qa-play-${index + 1}`,
      });
      index += 1;
    }
  }

  return plays;
}
