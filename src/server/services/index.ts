import type { LimiterNamespace } from "../limiter/client";
import type { MusicService } from "./MusicService";
import { createSpotifyService } from "./spotify";

/**
 * Every music service this build ships.
 *
 * The OAuth routes resolve whatever this list contains, so a service lands by
 * appending its implementation here (T12 to T17). A service that is listed but
 * flagged off is refused by the registry, and an unlisted one is reported as
 * unsupported, so a half-landed service cannot be reached.
 *
 * The list is built from the Worker bindings rather than exported as a
 * constant because each service needs its own credentials and the limiter
 * binding; T14 to T17 extend `MusicServiceBindings` and append their factory.
 */
export interface MusicServiceBindings {
  readonly SPOTIFY_CLIENT_ID: string;
  readonly SPOTIFY_CLIENT_SECRET: string;
  readonly UPSTREAM_LIMITER: LimiterNamespace;
}

export const musicServices = (
  bindings: MusicServiceBindings,
): readonly MusicService[] => [createSpotifyService(bindings)];
