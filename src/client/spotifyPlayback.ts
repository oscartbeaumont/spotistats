import { createSignal } from "solid-js";

import type { StatsRange, TopPage } from "~/api";
import { isoDayFromNumber, isoDayNumber } from "~/lib/weeks";

import { api } from "./api";

/**
 * Rewind's browser playback (T35).
 *
 * The Spotify Web Playback SDK turns the page into a Spotify device, and this
 * module is the one place that owns that device: it loads the SDK once, keeps a
 * single player named "Spotistats", gets short-lived tokens from
 * `/api/spotify/playback-token`, and starts the selected period's top tracks.
 *
 * Playback is best-effort. Every failure becomes a value on `playbackStatus`
 * for the page to draw; nothing here throws into the story, because a failed
 * song must never take the visual Rewind down with it.
 */

/** The SDK's CDN entry, loaded once per document. */
const sdkSrc = "https://sdk.scdn.co/spotify-player.js";

/** The one device name this app answers to in Spotify's device picker. */
const playerName = "Spotistats";

/** The period a Rewind is playing. */
export interface RewindPlaybackQuery {
  readonly range: StatsRange;
  readonly from?: string;
  readonly to?: string;
  /** The Monday of the selected week, when the 7-day range has one. */
  readonly week?: string;
}

export type PlaybackErrorCode =
  | "unauthorized"
  | "no-connection"
  | "missing-scopes"
  | "reauth-required"
  | "premium"
  | "no-tracks"
  | "autoplay"
  | "network"
  | "unavailable";

export type PlaybackStatus =
  | { readonly state: "idle" }
  | { readonly state: "connecting" }
  | { readonly state: "playing" }
  | { readonly state: "paused" }
  | {
      readonly state: "error";
      readonly code: PlaybackErrorCode;
      readonly message: string;
      /** A retry can plausibly help; a reconnect or an upgrade cannot. */
      readonly retryable: boolean;
    };

const [status, setStatus] = createSignal<PlaybackStatus>({ state: "idle" });

/** The reactive state the Rewind page draws. */
export const playbackStatus = status;

/** A failure with a code the page can turn into the right next action. */
export class PlaybackError extends Error {
  readonly code: PlaybackErrorCode;
  readonly retryable: boolean;

  constructor(code: PlaybackErrorCode, message: string, retryable: boolean) {
    super(message);
    this.name = "PlaybackError";
    this.code = code;
    this.retryable = retryable;
  }
}

/* -------------------------------------------------------------------------- */
/* Pure helpers                                                               */

/** Spotify plays a track by URI, not by its Web API id. */
export const spotifyTrackUri = (trackId: string): string =>
  `spotify:track:${trackId}`;

/**
 * The URIs a top-tracks page asks the player to queue.
 *
 * Only Spotify rows are usable by a Spotify device, and a repeated id would
 * make Spotify reject the whole request, so the list is filtered and deduped
 * in the order the top list gave it.
 */
export function trackUrisFromTopPage(page: TopPage): string[] {
  const uris: string[] = [];
  const seen = new Set<string>();

  for (const row of page.rows) {
    if (row.type !== "track") continue;
    if (row.service !== "spotify") continue;
    if (row.trackId === "" || seen.has(row.trackId)) continue;

    seen.add(row.trackId);
    uris.push(spotifyTrackUri(row.trackId));
  }

  return uris;
}

/** A stats query narrowed to a concrete calendar window. */
export interface PlaybackPeriod {
  readonly range: StatsRange;
  readonly from?: string;
  readonly to?: string;
}

/**
 * The exact history window playback reads.
 *
 * Playback uses the plays Spotistats kept, not Spotify's 4-week ranking, so the
 * audio matches the cards on screen. A selected week is expressed as a custom
 * Monday-to-Sunday window because the 7-day range alone means "the last seven
 * days", not "that particular week".
 */
export function playbackPeriod(query: RewindPlaybackQuery): PlaybackPeriod {
  if (query.range !== "7d" || query.week === undefined) {
    return { range: query.range, from: query.from, to: query.to };
  }

  const monday = isoDayNumber(query.week);

  if (monday === null) {
    return { range: query.range, from: query.from, to: query.to };
  }

  return {
    range: "custom",
    from: query.week,
    to: isoDayFromNumber(monday + 6),
  };
}

/**
 * The period's top Spotify tracks, as playback URIs.
 *
 * Only rows Spotify owns can be played by a Spotify device; a period whose top
 * list is another service's is an error the page explains, not a silent mix.
 */
export async function rewindTrackUris(
  query: RewindPlaybackQuery,
): Promise<string[]> {
  const period = playbackPeriod(query);

  return trackUrisFromTopPage(
    await api.top("tracks", {
      range: period.range,
      from: period.from,
      to: period.to,
      source: "history",
      limit: 50,
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Tokens                                                                     */

interface PlaybackToken {
  readonly accessToken: string;
  readonly expiresAtMs: number | null;
}

const isPlaybackToken = (value: unknown): value is PlaybackToken => {
  if (typeof value !== "object" || value === null) return false;

  const body = value as {
    readonly accessToken?: unknown;
    readonly expiresAtMs?: unknown;
  };

  return (
    typeof body.accessToken === "string" &&
    (body.expiresAtMs === null || typeof body.expiresAtMs === "number")
  );
};

/** The message the token route sent, when it sent one. */
const errorBody = async (
  response: Response,
): Promise<{ code: string | null; message: string | null }> => {
  try {
    const body: unknown = await response.json();

    if (typeof body !== "object" || body === null) {
      return { code: null, message: null };
    }

    const record = body as { readonly error?: unknown; readonly message?: unknown };

    return {
      code: typeof record.error === "string" ? record.error : null,
      message: typeof record.message === "string" ? record.message : null,
    };
  } catch {
    return { code: null, message: null };
  }
};

/** Fetches the SDK's token, mapping the route's statuses onto next actions. */
async function fetchPlaybackToken(): Promise<PlaybackToken> {
  let response: Response;

  try {
    response = await fetch("/api/spotify/playback-token", {
      headers: { accept: "application/json" },
      cache: "no-store",
    });
  } catch {
    throw new PlaybackError(
      "network",
      "Couldn't reach Spotistats to start playback. Check your connection.",
      true,
    );
  }

  if (!response.ok) {
    const { code, message } = await errorBody(response);

    if (response.status === 401) {
      throw new PlaybackError(
        "unauthorized",
        message ?? "Sign in to play your Rewind.",
        false,
      );
    }

    if (response.status === 404 && (code === null || code === "no-connection")) {
      throw new PlaybackError(
        "no-connection",
        message ?? "Connect Spotify in Settings to play your Rewind.",
        false,
      );
    }

    if (response.status === 409 && code === "missing-scopes") {
      throw new PlaybackError(
        "missing-scopes",
        message ?? "Reconnect Spotify in Settings to allow playback.",
        false,
      );
    }

    if (response.status === 409 && code === "reauth-required") {
      throw new PlaybackError(
        "reauth-required",
        message ?? "Reconnect Spotify in Settings to play your Rewind.",
        false,
      );
    }

    throw new PlaybackError(
      "unavailable",
      message ?? "Playback is unavailable right now.",
      response.status >= 500,
    );
  }

  let body: unknown;

  try {
    body = await response.json();
  } catch {
    throw new PlaybackError(
      "unavailable",
      "Spotify didn't send a usable playback token.",
      true,
    );
  }

  if (!isPlaybackToken(body)) {
    throw new PlaybackError(
      "unavailable",
      "Spotify didn't send a usable playback token.",
      true,
    );
  }

  return body;
}

/* -------------------------------------------------------------------------- */
/* SDK                                                                        */

let sdk: Promise<void> | null = null;

/** Loads `spotify-player.js` once and resolves when the global is ready. */
function loadSdk(): Promise<void> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.reject(
      new PlaybackError("unavailable", "Playback needs a browser.", false),
    );
  }

  if (window.Spotify !== undefined) return Promise.resolve();

  if (sdk !== null) return sdk;

  sdk = new Promise<void>((resolve, reject) => {
    const previous = window.onSpotifyWebPlaybackSDKReady ?? null;

    window.onSpotifyWebPlaybackSDKReady = () => {
      previous?.();
      resolve();
    };

    const script =
      document.querySelector<HTMLScriptElement>("script[data-spotify-player]") ??
      document.createElement("script");

    script.addEventListener(
      "error",
      () => {
        sdk = null;
        // A retry must be able to add a fresh script; leaving the failed one
        // in the document would make the next load wait on an SDK that never
        // arrives.
        script.remove();
        reject(
          new PlaybackError(
            "unavailable",
            "The Spotify player couldn't load. Check your connection and try again.",
            true,
          ),
        );
      },
      { once: true },
    );

    if (!script.parentElement) {
      script.src = sdkSrc;
      script.async = true;
      script.dataset["spotifyPlayer"] = "";
      // oxlint-disable-next-line unicorn/prefer-dom-node-append -- Workers' HTMLRewriter Element.append shadows the DOM method here
      document.head.appendChild(script);
    }
  });

  return sdk;
}

let playerPromise: Promise<Spotify.Player> | null = null;
let player: Spotify.Player | null = null;
let deviceId: string | null = null;

/** Reports a failed start without throwing out of an SDK callback. */
function fail(error: unknown): void {
  if (error instanceof PlaybackError) {
    setStatus({
      state: "error",
      code: error.code,
      message: error.message,
      retryable: error.retryable,
    });

    return;
  }

  const message =
    error instanceof Error && error.message !== ""
      ? error.message
      : "Spotify couldn't start playback.";

  setStatus({
    state: "error",
    code: "unavailable",
    message,
    retryable: true,
  });
}

/** The SDK's error strings, separated from the ones a user can fix. */
function failSdk(message: string, code: PlaybackErrorCode = "unavailable"): void {
  const blocked = /autoplay|user gesture|not allowed|interact/i.test(message);

  setStatus({
    state: "error",
    code: blocked ? "autoplay" : code,
    message: blocked
      ? "Your browser blocked autoplay. Press play to start."
      : code === "premium"
        ? "Spotify Premium is required to play Rewind."
        : message === ""
          ? "Spotify couldn't play this period."
          : `Spotify couldn't play this: ${message}`,
    retryable: code !== "premium",
  });
}

/** Builds the one player, wiring the events the page reacts to. */
async function ensurePlayer(): Promise<Spotify.Player> {
  if (playerPromise !== null) return playerPromise;

  playerPromise = (async () => {
    await loadSdk();

    const ctor = window.Spotify?.Player;

    if (ctor === undefined) {
      throw new PlaybackError(
        "unavailable",
        "The Spotify player didn't load. Check your connection and try again.",
        true,
      );
    }

    const created = new ctor({
      name: playerName,
      volume: 0.8,
      getOAuthToken: (callback) => {
        void fetchPlaybackToken()
          .then((token) => callback(token.accessToken))
          .catch((error: unknown) => fail(error));
      },
    });

    player = created;

    created.addListener("initialization_error", ({ message }) => failSdk(message));
    created.addListener("authentication_error", ({ message }) => failSdk(message));
    created.addListener("account_error", () => failSdk("", "premium"));
    created.addListener("playback_error", ({ message }) => failSdk(message));
    created.addListener("not_ready", () => {
      deviceId = null;
    });
    created.addListener("player_state_changed", (state) => {
      if (state === null) return;

      // An SDK event must not overwrite a failure or a stop: only a player
      // this page is actually driving may report playing or paused.
      setStatus((current) =>
        current.state === "error" || current.state === "idle"
          ? current
          : { state: state.paused ? "paused" : "playing" },
      );
    });

    const ready = new Promise<void>((resolve, reject) => {
      created.addListener("ready", ({ device_id }) => {
        deviceId = device_id;
        resolve();
      });

      // A connect that never readies would leave the page saying
      // "Connecting…" forever; report it instead.
      window.setTimeout(() => {
        reject(
          new PlaybackError(
            "unavailable",
            "The Spotify player didn't become ready. Try again.",
            true,
          ),
        );
      }, 20_000);
    });

    const connected = await created.connect();

    if (!connected) {
      throw new PlaybackError(
        "unavailable",
        "Spotify didn't accept the browser player. Try again.",
        true,
      );
    }

    await ready;

    return created;
  })();

  try {
    return await playerPromise;
  } catch (error) {
    playerPromise = null;
    player = null;

    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* Playback                                                                   */

/** Spotify's Web API, authorised with the browser token. */
async function apiRequest(
  token: string,
  path: string,
  body: unknown,
): Promise<void> {
  let response: Response;

  try {
    response = await fetch(`https://api.spotify.com/v1${path}`, {
      method: "PUT",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    });
  } catch {
    throw new PlaybackError(
      "network",
      "Couldn't reach Spotify. Check your connection and try again.",
      true,
    );
  }

  if (response.ok) return;

  if (response.status === 401) {
    throw new PlaybackError(
      "reauth-required",
      "Reconnect Spotify in Settings to play your Rewind.",
      false,
    );
  }

  if (response.status === 403) {
    throw new PlaybackError(
      "premium",
      "Spotify Premium is required to play Rewind.",
      false,
    );
  }

  if (response.status === 429) {
    throw new PlaybackError(
      "unavailable",
      "Spotify is limiting playback right now. Try again in a moment.",
      true,
    );
  }

  throw new PlaybackError(
    "unavailable",
    "Spotify couldn't start playback on this browser. Try again.",
    true,
  );
}

let lastQuery: RewindPlaybackQuery | null = null;
let startId = 0;

/**
 * Starts the period's top tracks on this browser.
 *
 * Never rejects: an account without Spotify, a missing permission, a free
 * account and a blocked autoplay all land on `playbackStatus` so the story
 * keeps playing.
 */
export async function startRewindPlayback(
  query: RewindPlaybackQuery,
): Promise<void> {
  const attempt = ++startId;

  lastQuery = query;
  setStatus({ state: "connecting" });

  try {
    const token = await fetchPlaybackToken();

    if (attempt !== startId) return;

    const active = await ensurePlayer();

    if (attempt !== startId) return;

    const id = deviceId;

    if (id === null) {
      throw new PlaybackError(
        "unavailable",
        "The Spotify player is not ready. Try again.",
        true,
      );
    }

    // Called during the click's gesture, this lets the browser start audio
    // where it would otherwise block it.
    try {
      await active.activateElement();
    } catch {
      // Older SDKs have no such method; the play request still gets a chance.
    }

    const uris = await rewindTrackUris(query);

    if (attempt !== startId) return;

    if (uris.length === 0) {
      setStatus({
        state: "error",
        code: "no-tracks",
        message: "There are no Spotify tracks in this period to play.",
        retryable: false,
      });

      return;
    }

    // Move the account's playback to this device without starting it, then
    // start the chosen list explicitly.
    await apiRequest(token.accessToken, "/me/player", {
      device_ids: [id],
      play: false,
    });

    if (attempt !== startId) return;

    await apiRequest(
      token.accessToken,
      `/me/player/play?device_id=${encodeURIComponent(id)}`,
      { uris },
    );

    if (attempt !== startId) return;

    setStatus({ state: "playing" });
  } catch (error) {
    if (attempt !== startId) return;

    fail(error);
  }
}

/** Pauses the browser player, keeping the device connected for a resume. */
export async function pause(): Promise<void> {
  try {
    await player?.pause();
    setStatus({ state: "paused" });
  } catch (error) {
    fail(error);
  }
}

/**
 * Resumes a paused Rewind, or retries a failed one from the period it was
 * asked for.
 */
export async function resume(): Promise<void> {
  if (status().state === "error") {
    if (lastQuery !== null) await startRewindPlayback(lastQuery);

    return;
  }

  if (player === null) {
    if (lastQuery !== null) await startRewindPlayback(lastQuery);

    return;
  }

  try {
    await player.resume();
    setStatus({ state: "playing" });
  } catch (error) {
    fail(error);
  }
}

/** Stops playback (pausing, per the story's rule) and cancels a pending start. */
export async function stop(): Promise<void> {
  startId += 1;
  lastQuery = null;

  try {
    await player?.pause();
  } catch {
    // Stopping is best-effort; leaving the page must not throw.
  }

  setStatus({ state: "idle" });
}
