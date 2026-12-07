import assert from "node:assert/strict";

/**
 * Fictional fixtures and route stubs shared by the QA scenarios.
 *
 * Nothing here talks to Spotify or the worker: every request is fulfilled from
 * these objects, so screenshots never show real account data.
 */

export const DAY_MS = 86_400_000;

export const demoProfile = {
  id: "cdp-demo",
  display_name: "Demo listener",
  email: "demo@example.com",
  uri: "spotify:user:cdp-demo",
  external_urls: { spotify: "https://open.spotify.com/user/cdp-demo" },
  followers: { total: 1_234 },
  images: [],
};

export const demoToken = "cdp-demo-token";

export async function signIn(page: any) {
  await page.goto("/login");
  await page.evaluate((token: string) => {
    localStorage.setItem(
      "auth",
      JSON.stringify({
        status: "authenticated",
        accessToken: token,
        linkToUri: false,
        profile: {
          id: "cdp-demo",
          displayName: "Demo listener",
          email: "demo@example.com",
          followers: 1_234,
        },
      }),
    );
  }, demoToken);
}

export function sampleInsights(overrides: Record<string, unknown> = {}) {
  const now = Date.now();

  return {
    generatedAt: now,
    totals: {
      listens: 1_734,
      tracks: 412,
      artists: 96,
      listeningMs: 302_100_000,
      activeDays: 214,
      firstPlayedAtMs: now - 300 * DAY_MS,
      lastPlayedAtMs: now - 3_600_000,
    },
    streak: { current: 12, longest: 31, longestEndedOn: "2026-10-04" },
    hours: Array.from({ length: 24 }, (_, hour) =>
      hour >= 6 && hour <= 23 ? 4 + ((hour * 7) % 17) : 1,
    ),
    weekdays: [48, 62, 55, 71, 83, 96, 74],
    trend: Array.from({ length: 30 }, (_, index) => ({
      bucket: new Date(now - (29 - index) * DAY_MS).toISOString().slice(0, 10),
      listens: 30 + ((index * 13) % 40),
      listeningMs: (30 + ((index * 13) % 40)) * 213_000,
    })),
    trendUnit: "day",
    topTracks: ["Neon Hours", "Paper Satellites", "Soft Static", "Afterimage", "Night Bus Home"].map(
      (name, index) => ({
        trackId: `demo-track-${index}`,
        name,
        artistNames: ["Low Season", "Paper Satellites", "Mira Vale", "Soft Static", "Northbound"][index],
        imageUrl: null,
        externalUrl: "https://open.spotify.com/",
        listens: 42 - index * 6,
      }),
    ),
    topArtists: ["Low Season", "Mira Vale", "Northbound", "Soft Static", "Paper Satellites"].map(
      (name, index) => ({ name, listens: 61 - index * 8, tracks: 14 - index }),
    ),
    onePlayTracks: 212,
    lateNightListens: 308,
    busiestDay: { date: "2026-11-21", listens: 38 },
    ...overrides,
  };
}

export function trackingStatus(overrides: Record<string, unknown> = {}) {
  const now = Date.now();

  return {
    enabled: true,
    consentedAt: now - 120 * DAY_MS,
    authorizationExpiresAt: now + 60 * DAY_MS,
    lastReadAt: now - 60_000,
    disabledAt: null,
    lastPlayedAtMs: now - 3_600_000,
    lastSuccessAt: now - 60_000,
    lastError: null,
    listenCount: 1_734,
    recent: [
      {
        playedAt: new Date(now - 3_600_000).toISOString(),
        playedAtMs: now - 3_600_000,
        name: "Neon Hours",
        albumName: "Low Season",
        artistNames: "Low Season",
        imageUrl: null,
        externalUrl: "https://open.spotify.com/",
      },
      {
        playedAt: new Date(now - 7_200_000).toISOString(),
        playedAtMs: now - 7_200_000,
        name: "Paper Satellites",
        albumName: "Paper Satellites",
        artistNames: "Paper Satellites",
        imageUrl: null,
        externalUrl: "https://open.spotify.com/",
      },
    ],
    ...overrides,
  };
}

export const topTrack = (index: number) => ({
  name: `Demo Track ${index}`,
  type: "track",
  uri: `spotify:track:demo${index}`,
  external_urls: { spotify: `https://open.spotify.com/track/demo${index}` },
  images: [],
  artists: [{ name: `Demo Artist ${index % 7}` }],
  album: { images: [] },
});

export const savedAlbum = (index: number) => ({
  name: `Demo Album ${index}`,
  type: "album",
  uri: `spotify:album:demo${index}`,
  external_urls: { spotify: `https://open.spotify.com/album/demo${index}` },
  images: [],
  artists: [{ name: `Demo Artist ${index % 5}` }],
});

export const demoPlaylist = (index: number, overrides: Record<string, unknown> = {}) => ({
  id: `playlist${index}`,
  name: `Demo Playlist ${index}`,
  public: index % 3 !== 0,
  collaborative: index % 5 === 0,
  owner: { display_name: "Demo listener" },
  images: [],
  ...overrides,
});

interface SpotifyOptions {
  profile?: Record<string, unknown> | null;
  profileStatus?: number;
  currentlyPlaying?: Record<string, unknown> | null;
  topTracks?: (offset: number, range: string) => { items: unknown[]; next: string | null; total: number };
  albums?: (offset: number) => { items: unknown[]; next: string | null; total: number };
  playlists?: () => unknown[];
  playlistsStatus?: number;
  playlistTracks?: (offset: number) => { items: unknown[]; next: string | null; total: number };
  likedTracks?: (offset: number) => { items: unknown[]; next: string | null; total: number };
  recommendations?: unknown[];
  catalogTracks?: unknown[];
  savedFlags?: (ids: string[]) => boolean[];
  audioFeatures?: unknown[];
  createPlaylist?: unknown;
  setTracks?: unknown;
  setTracksStatus?: number;
}

const page = (items: unknown[], next: string | null, offset: number) => ({
  items,
  next,
  total: items.length + offset,
  limit: 50,
  offset,
});

/** Stubs every Spotify endpoint the app uses, from fictional data. */
export function stubSpotify(pageUnderTest: any, options: SpotifyOptions = {}) {
  const {
    profile = demoProfile,
    profileStatus = 200,
    currentlyPlaying = null,
    topTracks = (offset) => page(Array.from({ length: 8 }, (_, index) => topTrack(offset + index + 1)), null, offset),
    albums = (offset) => page(Array.from({ length: 8 }, (_, index) => ({ album: savedAlbum(offset + index + 1) })), null, offset),
    playlists = () => [demoPlaylist(1), demoPlaylist(2), demoPlaylist(3)],
    playlistsStatus = 200,
    playlistTracks = (offset) => page(Array.from({ length: 8 }, (_, index) => ({
      added_at: "2026-01-01T00:00:00Z",
      added_by: { id: "cdp-demo" },
      is_local: false,
      item: {
        id: `track-${offset + index}`,
        name: `Demo Playlist Song ${offset + index}`,
        album: { name: "Demo Album", release_date: "2026-01-01" },
        artists: [{ id: `artist-${index % 3}`, name: `Demo Artist ${index % 3}` }],
        duration_ms: 200_000,
        popularity: 50,
      },
    })), null, offset),
    likedTracks = (offset) => page(Array.from({ length: 8 }, (_, index) => ({
      added_at: "2026-01-01T00:00:00Z",
      item: {
        id: `liked-${offset + index}`,
        name: `Demo Liked Song ${offset + index}`,
        album: { name: "Demo Album", release_date: "2026-01-01" },
        artists: [{ id: `artist-${index % 3}`, name: `Demo Artist ${index % 3}` }],
        duration_ms: 200_000,
        popularity: 50,
      },
    })), null, offset),
    recommendations = [],
    catalogTracks = [],
    savedFlags = (ids) => ids.map(() => false),
    audioFeatures = [],
    createPlaylist = { id: "created-playlist", external_urls: { spotify: "https://open.spotify.com/playlist/created" } },
    setTracks = { snapshot_id: "snapshot" },
    setTracksStatus = 200,
  } = options;

  return pageUnderTest.route("https://api.spotify.com/**", async (route: any) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const offset = Number(url.searchParams.get("offset") ?? 0);

    if (path === "/v1/me" && request.method() === "GET") {
      if (profileStatus !== 200) return route.fulfill({ status: profileStatus, json: { error: { status: profileStatus } } });
      return route.fulfill({ json: profile ?? demoProfile });
    }

    if (path === "/v1/me/player/currently-playing") {
      if (currentlyPlaying === null) return route.fulfill({ status: 204 });
      return route.fulfill({ json: currentlyPlaying });
    }

    if (path === "/v1/me/top/tracks") {
      const range = url.searchParams.get("time_range") ?? "short_term";
      return route.fulfill({ json: topTracks(offset, range) });
    }

    if (path === "/v1/me/albums") return route.fulfill({ json: albums(offset) });

    if (path === "/v1/me/playlists") {
      if (request.method() === "POST") return route.fulfill({ status: 201, json: createPlaylist });
      if (playlistsStatus !== 200) return route.fulfill({ status: playlistsStatus, json: { error: { status: playlistsStatus } } });
      return route.fulfill({ json: { items: playlists(), next: null } });
    }

    if (/^\/v1\/playlists\/[^/]+\/tracks$/.test(path)) return route.fulfill({ json: playlistTracks(offset) });
    if (/^\/v1\/playlists\/[^/]+\/items$/.test(path) && request.method() === "PUT") {
      if (setTracksStatus !== 200) return route.fulfill({ status: setTracksStatus, json: { error: { status: setTracksStatus } } });
      return route.fulfill({ json: setTracks });
    }

    if (path === "/v1/me/tracks") return route.fulfill({ json: likedTracks(offset) });
    if (path === "/v1/me/tracks/contains") {
      const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean);
      return route.fulfill({ json: savedFlags(ids) });
    }

    if (path === "/v1/recommendations") return route.fulfill({ json: { tracks: recommendations } });
    if (path === "/v1/tracks") {
      const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean);
      return route.fulfill({ json: { tracks: ids.map((_, index) => catalogTracks[index] ?? null) } });
    }
    if (path === "/v1/artists") {
      const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean);
      return route.fulfill({ json: { artists: ids.map((id) => ({ id, genres: ["demo pop", "indie"] })) } });
    }
    if (path === "/v1/audio-features") {
      const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean);
      return route.fulfill({ json: { audio_features: ids.map((_, index) => audioFeatures[index] ?? null) } });
    }

    return route.fulfill({ status: 404, json: { error: { status: 404, message: `No stub for ${path}` } } });
  });
}

interface AccountOptions {
  status?: () => { status: number; body: unknown };
  insights?: () => { status: number; body: unknown };
  weeklyAccess?: () => { status: number; body: unknown };
  weeklyHistory?: () => { status: number; body: unknown };
  weeklyDetail?: (week: string) => { status: number; body: unknown };
  refresh?: () => { status: number; body: unknown };
  disable?: () => { status: number; body: unknown };
  deleteData?: () => { status: number; body: unknown };
  exportJson?: () => { status: number; body: unknown };
  exportCsv?: () => { status: number; body: unknown };
  discoveryHistory?: () => { status: number; body: unknown };
  discoveryKnown?: () => { status: number; body: unknown };
}

/** Stubs the worker's account API, with mutable handlers per state. */
export function stubAccount(page: any, options: AccountOptions = {}) {
  const ok = (body: unknown) => ({ status: 200, body });

  const handlers: Required<AccountOptions> = {
    status: () => ok(trackingStatus()),
    insights: () => ok(sampleInsights()),
    weeklyAccess: () => ok({ enabled: true, firstPlayedAtMs: Date.now() - 300 * DAY_MS }),
    weeklyHistory: () => ok({ weeks: [], hasMore: false }),
    weeklyDetail: (week: string) => ok({
      weekStart: week,
      weekEnd: new Date(Date.parse(`${week}T00:00:00Z`) + 6 * DAY_MS).toISOString().slice(0, 10),
      isPartial: false,
      insights: sampleInsights(),
    }),
    refresh: () => ok({ queued: true }),
    disable: () => ok(trackingStatus({
      enabled: false,
      disabledAt: Date.now(),
      listenCount: 0,
      recent: [],
      lastSuccessAt: null,
    })),
    deleteData: () => ok(trackingStatus({
      enabled: false,
      disabledAt: Date.now(),
      listenCount: 0,
      recent: [],
      lastSuccessAt: null,
      consentedAt: null,
    })),
    exportJson: () => ok({
      exportedAt: Date.now(),
      spotifyUserId: "cdp-demo",
      listenCount: 2,
      listens: [
        {
          id: "listen-1",
          playedAt: "2026-01-01T10:00:00Z",
          playedAtMs: Date.UTC(2026, 0, 1, 10),
          trackId: "demo-track-1",
          trackName: "Neon Hours",
          artistNames: "Low Season",
          albumName: "Low Season",
          durationMs: 200_000,
          contextType: "playlist",
          contextUri: "spotify:playlist:demo1",
          externalUrl: "https://open.spotify.com/",
        },
      ],
    }),
    exportCsv: () => ({
      status: 200,
      body: "played_at,track_name\n2026-01-01T10:00:00Z,Neon Hours\n",
    }),
    discoveryHistory: () => ok({ seeds: ["seed-1", "seed-2"], rediscovery: [] }),
    discoveryKnown: () => ok([]),
    ...options,
  };

  return page.route("**/api/account/**", async (route: any) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;

    const result = (() => {
      if (path === "/api/account/stats" && request.method() === "GET") return handlers.status();
      if (path === "/api/account/stats" && request.method() === "DELETE") return handlers.disable();
      if (path === "/api/account/stats/all") return handlers.deleteData();
      if (path === "/api/account/stats/insights") return handlers.insights();
      if (path === "/api/account/stats/weeks/access") return handlers.weeklyAccess();
      if (path === "/api/account/stats/weeks") return handlers.weeklyHistory();
      if (/^\/api\/account\/stats\/weeks\/[0-9-]+$/.test(path)) {
        return handlers.weeklyDetail(path.split("/").at(-1) as string);
      }
      if (path === "/api/account/stats/export/json") return handlers.exportJson();
      if (path === "/api/account/stats/export/csv") return handlers.exportCsv();
      if (path === "/api/account/stats/refresh") return handlers.refresh();
      if (path === "/api/account/discovery") return handlers.discoveryHistory();
      if (path === "/api/account/discovery/known") return handlers.discoveryKnown();
      return { status: 404, body: { _tag: "NotFound", message: `No stub for ${path}` } };
    })();

    if (result instanceof Promise) return route.fulfill({ status: (await result).status, json: (await result).body });

    if (result.status === 200) return route.fulfill({ status: 200, json: result.body });
    return route.fulfill({ status: result.status, json: result.body });
  });
}

/** No horizontal overflow, measured at the document root. */
export async function assertNoHorizontalOverflow(page: any, label: string) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(
    overflow.scrollWidth <= overflow.innerWidth + 1,
    `${label}: horizontal overflow ${overflow.scrollWidth} > ${overflow.innerWidth}`,
  );
}

export async function setFontScale(page: any, percent: number) {
  await page.evaluate((value: number) => {
    document.documentElement.style.fontSize = `${value}%`;
  }, percent);
}
