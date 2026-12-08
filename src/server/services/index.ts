import type { MusicService } from "./MusicService";

/**
 * Every music service this build ships.
 *
 * The OAuth routes resolve whatever this list contains, so a service lands by
 * appending its implementation here (T12 to T17). A service that is listed but
 * flagged off is refused by the registry, and an unlisted one is reported as
 * unsupported, so a half-landed service cannot be reached.
 */
export const musicServices: readonly MusicService[] = [];
