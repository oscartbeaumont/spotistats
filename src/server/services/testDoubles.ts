import { Effect, Option, Stream } from "effect";

import type { ServiceId } from "~/api";

import { defineMusicService } from "./capabilities";
import type {
  LibraryReader,
  MusicService,
  MusicServiceParts,
  OAuthProvider,
  OAuthTokens,
  ServiceIdentity,
} from "./MusicService";

/**
 * Minimal doubles shared by the service-abstraction tests.
 *
 * They are deliberately boring: a test that needs a service to have only a
 * library reader starts from \`fakeService\` and adds that one part, so the
 * capability derivation is exercised the same way a real service would use it.
 */

export const fakeTokens: OAuthTokens = {
  accessToken: "refreshed-access-token",
  refreshToken: null,
  expiresInMs: 3_600_000,
  scopes: ["read"],
};

export const fakeIdentity: ServiceIdentity = {
  externalUserId: "external-user",
  displayName: "Test Listener",
  email: null,
  avatarUrl: null,
};

export const fakeAuth = (overrides: Partial<OAuthProvider> = {}): OAuthProvider => ({
  supportsPkce: true,
  scopes: { read: ["read"], write: ["write"] },
  authorizeUrl: () => "https://example.test/authorize",
  exchangeCode: () => Effect.succeed(fakeTokens),
  refresh: () => Effect.succeed(fakeTokens),
  identity: () => Effect.succeed(fakeIdentity),
  ...overrides,
});

/** A reader whose every category is empty. */
export const emptyReader: LibraryReader = {
  playlists: () => Stream.empty,
  playlistItems: () => Stream.empty,
  likedTracks: () => Stream.empty,
  savedAlbums: () => Stream.empty,
  followedArtists: () => Stream.empty,
};

export const fakeService = (
  id: ServiceId,
  overrides: Partial<MusicServiceParts> = {},
): MusicService =>
  defineMusicService({
    id,
    auth: fakeAuth(),
    history: Option.none(),
    backfill: Option.none(),
    nowPlaying: Option.none(),
    top: Option.none(),
    libraryRead: Option.none(),
    libraryWrite: Option.none(),
    catalog: Option.none(),
    ...overrides,
  });