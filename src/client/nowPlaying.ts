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
 * One poll of the live card.
 *
 * A request that failed (a dropped connection, a 5xx, an aborted signal) is
 * not evidence that nothing is playing: the caller keeps the last good card
 * and tries again. Only a successful body can say "nothing is playing", so the
 * two answers stay distinct instead of both becoming `null`.
 */
export type NowPlayingPoll =
  | { readonly ok: true; readonly info: NowPlayingInfo | null }
  | { readonly ok: false };

export async function fetchNowPlaying(
  signal?: AbortSignal,
): Promise<NowPlayingPoll> {
  try {
    const response = await fetch("/api/now-playing", {
      headers: { accept: "application/json" },
      cache: "no-store",
      signal,
    });

    if (!response.ok) return { ok: false };

    return { ok: true, info: Option.getOrNull(decodeNowPlaying(await response.json())) };
  } catch {
    return { ok: false };
  }
}

const [nowPlayingVisible, setNowPlayingVisible] = createSignal(false);

/**
 * Whether the Overview's full now-playing card is on screen. The phone's mini
 * player reads this and renders nothing while the card already shows the same
 * track, so the two never cover each other.
 */
export { nowPlaying, nowPlayingVisible };

export function updateNowPlaying(info: NowPlayingInfo | null): void {
  setNowPlaying(info);
}

export function updateNowPlayingVisible(visible: boolean): void {
  setNowPlayingVisible(visible);
}
