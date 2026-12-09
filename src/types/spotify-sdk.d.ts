/**
 * The Spotify Web Playback SDK, as much of it as Rewind uses.
 *
 * The SDK ships no types of its own. These declarations are deliberately
 * narrow: the player only needs a device to connect, playback controls, and
 * the handful of events the page reacts to.
 */

declare namespace Spotify {
  interface PlaybackState {
    readonly paused: boolean;
    readonly position: number;
    readonly duration: number;
    readonly track_window: {
      readonly current_track: {
        readonly id: string | null;
        readonly name: string;
        readonly uri: string;
        readonly artists: ReadonlyArray<{ readonly name: string }>;
      } | null;
    };
  }

  interface PlayerInit {
    readonly name: string;
    readonly getOAuthToken: (callback: (token: string) => void) => void;
    readonly volume?: number;
  }

  interface Player {
    connect(): Promise<boolean>;
    disconnect(): void;
    activateElement(): Promise<void>;
    pause(): Promise<void>;
    resume(): Promise<void>;
    togglePlay(): Promise<void>;
    getCurrentState(): Promise<PlaybackState | null>;
    addListener(event: "ready" | "not_ready", callback: (payload: { readonly device_id: string }) => void): boolean;
    addListener(event: "player_state_changed", callback: (state: PlaybackState | null) => void): boolean;
    addListener(
      event: "initialization_error" | "authentication_error" | "account_error" | "playback_error",
      callback: (payload: { readonly message: string }) => void,
    ): boolean;
    removeListener(event: string, callback?: (...args: never[]) => void): boolean;
  }

  const Player: new (init: PlayerInit) => Player;
}

interface Window {
  Spotify?: { readonly Player: typeof Spotify.Player };
  onSpotifyWebPlaybackSDKReady?: (() => void) | null;
}
