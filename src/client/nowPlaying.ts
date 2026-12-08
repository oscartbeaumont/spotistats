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

export { nowPlaying };

export function updateNowPlaying(info: NowPlayingInfo | null): void {
  setNowPlaying(info);
}
