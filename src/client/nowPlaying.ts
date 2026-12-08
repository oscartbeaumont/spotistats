import { Option, Schema } from "effect";
import { createSignal } from "solid-js";

import type { ServiceId } from "~/api";

/**
 * What the shell's mini player shows.
 *
 * The value is filled by whichever page polls now-playing (T29/T12); the shell
 * only draws it. A module-level signal is safe because nothing sets it during a
 * server render: the bar is absent in the SSR HTML and appears after the page
 * that owns the data mounts.
 */
export interface NowPlayingInfo {
  readonly title: string;
  readonly artists: ReadonlyArray<string>;
  readonly imageUrl: string | null;
  readonly service: ServiceId;
  readonly isPlaying: boolean;
  /** Position and length, when the source knows them. */
  readonly progressMs: number | null;
  readonly durationMs: number | null;
}

const [nowPlaying, setNowPlaying] = createSignal<NowPlayingInfo | null>(null);

/**
 * The wire shape of `GET /api/now-playing`. It is declared here rather than in
 * the shared `HttpApi` contract because the route is a raw handler: its common
 * answer is a JSON `null`, and it is polled outside the typed client.
 */
const NowPlayingResponse = Schema.Struct({
  service: Schema.Literals([
    "spotify",
    "apple-music",
    "youtube-music",
    "lastfm",
    "soundcloud",
  ]),
  title: Schema.String,
  artists: Schema.Array(Schema.String),
  imageUrl: Schema.NullOr(Schema.String),
  progressMs: Schema.NullOr(Schema.Finite),
  durationMs: Schema.NullOr(Schema.Finite),
  isPlaying: Schema.Boolean,
});

const decodeNowPlaying = Schema.decodeUnknownOption(NowPlayingResponse);

/**
 * One poll of the live card. A failed or unreadable answer is "nothing is
 * playing": the card must never break the overview, and the next poll may
 * still succeed.
 */
export async function fetchNowPlaying(
  signal?: AbortSignal,
): Promise<NowPlayingInfo | null> {
  try {
    const response = await fetch("/api/now-playing", {
      headers: { accept: "application/json" },
      cache: "no-store",
      signal,
    });

    if (!response.ok) return null;

    return Option.getOrNull(decodeNowPlaying(await response.json()));
  } catch {
    return null;
  }
}

export { nowPlaying };

export function updateNowPlaying(info: NowPlayingInfo | null): void {
  setNowPlaying(info);
}
