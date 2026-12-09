import { Effect, Option, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AcquireResult } from "../../limiter/bucket";
import {
  Upstream,
  type LimiterNamespace,
  type LimiterStub,
  type UpstreamOptions,
} from "../../limiter/client";
import { CAPABILITIES } from "../capabilities";
import { apiSignature } from "./signature";
import { lastfmService } from "./index";

/**
 * The service against a stubbed network.
 *
 * The fixtures are minimal but shaped like Last.fm's JSON: counts as strings,
 * `"#text"` artist fields, and the numeric error codes the mapping depends on.
 */

const idOf = (name: string): DurableObjectId => ({
  name,
  toString: () => name,
  equals: (other) => other.name === name,
});

const limiter = (): LimiterStub => ({
  acquire: async (): Promise<AcquireResult> => ({
    kind: "granted",
    grantedAtMs: 0,
  }),
  report429: async () => ({ kind: "reported" }),
});

/** One attempt and no waiting, so an upstream error surfaces immediately. */
const noWaiting: UpstreamOptions = {
  maxAttempts: 1,
  sleep: () => Effect.void,
  random: () => 0,
};

const service = (options: UpstreamOptions = noWaiting) => {
  const namespace: LimiterNamespace = { idFromName: idOf, get: limiter };

  return lastfmService({
    apiKey: "app-key",
    sharedSecret: "shared-secret",
    upstream: Upstream.make({ UPSTREAM_LIMITER: namespace }, options),
  });
};

const connection = {
  identityId: "identity-1",
  externalUserId: "ada",
  accessToken: "session-key",
  scopes: [] as readonly string[],
};

interface TrackOverrides {
  readonly artist?: { readonly "#text": string; readonly mbid?: string };
  readonly name?: string;
  readonly mbid?: string;
  readonly album?: { readonly "#text": string };
  readonly url?: string;
  readonly image?: ReadonlyArray<{
    readonly size: string;
    readonly "#text": string;
  }>;
  readonly duration?: string;
  readonly date?: { readonly uts: string; readonly "#text"?: string };
  readonly "@attr"?: { readonly nowplaying?: string };
}

const track = (overrides: TrackOverrides = {}) => ({
  artist: { "#text": "M83", mbid: "" },
  name: "Midnight City",
  mbid: "track-1",
  album: { "#text": "Hurry Up, We're Dreaming" },
  url: "https://www.last.fm/music/M83/_/Midnight+City",
  image: [{ size: "extralarge", "#text": "https://img.test/xl.jpg" }],
  duration: "243",
  date: { uts: "1700000000", "#text": "17 Nov 2023" },
  ...overrides,
});

const recentPage = (
  tracks: readonly unknown[],
  counts: { page?: string; totalPages?: string; total?: string } = {},
) => ({
  recenttracks: {
    track: tracks,
    "@attr": {
      page: counts.page ?? "1",
      perPage: "200",
      totalPages: counts.totalPages ?? "1",
      total: counts.total ?? String(tracks.length),
    },
  },
});

/** One page of a three-page backfill, named for its position. */
const backfillResponse = (name: string, page: string) =>
  Response.json(
    recentPage([track({ name })], {
      page,
      totalPages: "3",
      total: "3",
    }),
  );

const responses = (
  bodies: ReadonlyArray<Response | ((request: Request) => Response)>,
) => {
  const queue = [...bodies];
  const mock = vi.fn(async (request: Request) => {
    const next = queue.shift();

    if (next === undefined) {
      throw new Error(`Unexpected request to ${request.url}`);
    }

    return typeof next === "function" ? next(request) : next;
  });

  vi.stubGlobal("fetch", mock);

  return mock;
};

const requestUrls = (mock: ReturnType<typeof responses>) =>
  mock.mock.calls.map((call) => new URL(call[0].url));

const collect = <A, E>(stream: Stream.Stream<A, E>): Promise<ReadonlyArray<A>> =>
  Effect.runPromise(Stream.runCollect(stream));

/** The fields of a declared failure this suite inspects. */
interface Failure {
  readonly _tag?: string;
  readonly service?: string;
  readonly status?: number | null;
  readonly retryAfterMs?: number;
  readonly message?: string;
}

const failureOf = (promise: Promise<unknown>): Promise<Failure> =>
  promise.then(
    () => {
      throw new Error("Expected the call to fail");
    },
    // SAFETY: the suite controls the program under test, so a rejection is one
    // of the declared failures read through the fields above.
    (error: unknown) => error as Failure,
  );

afterEach(() => vi.unstubAllGlobals());

describe("sign-in", () => {
  it("sends the browser to Last.fm with the state on the callback", () => {
    const url = new URL(
      service().auth.authorizeUrl({
        state: "state-123",
        redirectUri: "https://app.test/api/auth/lastfm/callback",
        scopes: [],
      }),
    );

    expect(url.origin).toBe("https://www.last.fm");
    expect(url.pathname).toBe("/api/auth/");
    expect(url.searchParams.get("api_key")).toBe("app-key");
    expect(url.searchParams.get("cb")).toBe(
      "https://app.test/api/auth/lastfm/callback?state=state-123",
    );
  });

  it("exchanges the callback token for a session key", async () => {
    const mock = responses([
      Response.json({ session: { name: "ada", key: "session-key" } }),
    ]);

    const tokens = await Effect.runPromise(
      service().auth.exchangeCode({
        code: "callback-token",
        redirectUri: "https://app.test/api/auth/lastfm/callback",
      }),
    );

    const [url] = requestUrls(mock);

    expect(url?.searchParams.get("method")).toBe("auth.getSession");
    expect(url?.searchParams.get("token")).toBe("callback-token");
    expect(url?.searchParams.get("format")).toBe("json");
    expect(url?.searchParams.get("api_sig")).toBe(
      apiSignature(
        {
          method: "auth.getSession",
          api_key: "app-key",
          token: "callback-token",
        },
        "shared-secret",
      ),
    );
    expect(tokens).toMatchObject({
      accessToken: "session-key",
      refreshToken: "session-key",
      expiresInMs: null,
    });
  });

  it("reads the identity behind the session key", async () => {
    const mock = responses([
      Response.json({
        user: {
          name: "ada",
          realname: "Ada Lovelace",
          image: [
            { size: "small", "#text": "https://img.test/small.jpg" },
            { size: "mega", "#text": "https://img.test/mega.jpg" },
          ],
        },
      }),
    ]);

    const identity = await Effect.runPromise(
      service().auth.identity("session-key"),
    );

    const [url] = requestUrls(mock);

    expect(url?.searchParams.get("method")).toBe("user.getInfo");
    expect(url?.searchParams.get("sk")).toBe("session-key");
    expect(identity).toEqual({
      externalUserId: "ada",
      displayName: "Ada Lovelace",
      email: null,
      emailVerified: false,
      avatarUrl: "https://img.test/mega.jpg",
    });
  });

  it("reuses the session key when asked to refresh", async () => {
    const tokens = await Effect.runPromise(
      service().auth.refresh({
        refreshToken: "session-key",
        externalUserId: "ada",
      }),
    );

    expect(tokens).toMatchObject({
      accessToken: "session-key",
      expiresInMs: null,
    });
  });
});

describe("history", () => {
  it("pages from the newest scrobbles and skips now playing", async () => {
    const mock = responses([
      Response.json(
        recentPage(
          [
            track({ "@attr": { nowplaying: "true" }, date: undefined }),
            track(),
          ],
          { page: "1", totalPages: "2", total: "3" },
        ),
      ),
      Response.json(
        recentPage([track({ name: "Outro", mbid: "track-2", date: { uts: "1600000000" } })], {
          page: "2",
          totalPages: "2",
          total: "3",
        }),
      ),
    ]);

    const history = Option.getOrThrow(service().history);

    const pages = await collect(history.fetchSince(connection, null));

    expect(pages).toHaveLength(2);
    expect(pages[0]?.plays).toHaveLength(1);
    expect(pages[1]?.plays[0]?.track.title).toBe("Outro");
    expect(pages[0]?.nextCursor).toBe("1700000000");
    expect(pages[1]?.nextCursor).toBe("1700000000");
    expect(pages[1]?.plays[0]?.playedAtMs).toBe(1_600_000_000_000);
    expect(requestUrls(mock).map((url) => url.searchParams.get("page"))).toEqual([
      "1",
      "2",
    ]);
    expect(requestUrls(mock)[0]?.searchParams.get("from")).toBeNull();
    expect(requestUrls(mock)[0]?.searchParams.get("extended")).toBe("1");
    expect(requestUrls(mock)[0]?.searchParams.get("limit")).toBe("200");
    expect(requestUrls(mock)[0]?.searchParams.get("user")).toBe("ada");
    expect(mock.mock.calls[0]?.[0].headers.get("user-agent")).toBe(
      "Spotistats/1.0 (+https://spotistats.otbeaumont.me)",
    );
  });

  it("sends the cursor as from", async () => {
    const mock = responses([Response.json(recentPage([track()]))]);

    const history = Option.getOrThrow(service().history);

    await collect(history.fetchSince(connection, "1600000000"));

    expect(requestUrls(mock)[0]?.searchParams.get("from")).toBe("1600000000");
  });

  it("walks a backfill from the oldest page to the newest", async () => {
    const mock = responses([
      backfillResponse("Oldest", "3"),
      backfillResponse("Middle", "2"),
      backfillResponse("Newest", "1"),
    ]);

    const backfill = Option.getOrThrow(service().backfill);

    const pages = await collect(backfill.backfill(connection, "3"));

    expect(
      requestUrls(mock).map((url) => url.searchParams.get("page")),
    ).toEqual(["3", "2", "1"]);
    expect(pages.map((page) => page.plays[0]?.track.title)).toEqual([
      "Oldest",
      "Middle",
      "Newest",
    ]);
    expect(pages.at(-1)?.nextCursor).toBeNull();

    // Every page is read from the one window captured when the walk started.
    const bounds = requestUrls(mock).map((url) => url.searchParams.get("to"));

    expect(new Set(bounds).size).toBe(1);
    expect(Number(bounds[0])).toBeGreaterThan(0);
  });

  it("finds the last page before walking a fresh backfill", async () => {
    const mock = responses([
      Response.json(recentPage([track()], { page: "1", totalPages: "2" })),
      Response.json(
        recentPage([track({ name: "Oldest" })], {
          page: "2",
          totalPages: "2",
        }),
      ),
      Response.json(recentPage([track()], { page: "1", totalPages: "2" })),
    ]);

    const backfill = Option.getOrThrow(service().backfill);

    const pages = await collect(backfill.backfill(connection, null));

    // Page 1 is read once to learn how many there are, then the walk ends on
    // it, so the newest page is requested twice and the oldest once.
    expect(
      requestUrls(mock).map((url) => url.searchParams.get("page")),
    ).toEqual(["1", "2", "1"]);
    expect(pages.map((page) => page.plays[0]?.track.title)).toEqual([
      "Oldest",
      "Midnight City",
    ]);

    const bounds = requestUrls(mock).map((url) => url.searchParams.get("to"));

    expect(new Set(bounds).size).toBe(1);
    expect(Number(bounds[0])).toBeGreaterThan(0);
  });

  it("reports an exact precision", () => {
    expect(Option.getOrThrow(service().history).precision).toBe("exact");
  });
});

describe("now playing", () => {
  it("returns the entry Last.fm flags as now playing", async () => {
    responses([
      Response.json(
        recentPage([
          track({ "@attr": { nowplaying: "true" }, date: undefined }),
        ]),
      ),
    ]);

    const source = Option.getOrThrow(service().nowPlaying);

    const now = await Effect.runPromise(source.nowPlaying(connection));

    expect(Option.isSome(now)).toBe(true);
    expect(Option.getOrThrow(now)).toMatchObject({
      isPlaying: true,
      track: { title: "Midnight City", service: "lastfm" },
    });
  });

  it("returns none when the newest track is a finished scrobble", async () => {
    responses([Response.json(recentPage([track()]))]);

    const source = Option.getOrThrow(service().nowPlaying);

    const now = await Effect.runPromise(source.nowPlaying(connection));

    expect(Option.isNone(now)).toBe(true);
  });
});

describe("top lists", () => {
  it("maps a Last.fm period and returns track refs", async () => {
    const mock = responses([
      Response.json({
        toptracks: {
          track: [
            {
              artist: { name: "M83", mbid: "artist-1" },
              name: "Midnight City",
              mbid: "track-1",
              url: "https://www.last.fm/music/M83/_/Midnight+City",
              image: [],
              duration: "243",
              playcount: "12",
            },
          ],
          "@attr": { page: "1", totalPages: "1", total: "1" },
        },
      }),
    ]);

    const source = Option.getOrThrow(service().top);

    const pages = await collect(
      source.top(connection, { kind: "tracks", range: "4weeks", limit: 5 }),
    );

    expect(requestUrls(mock)[0]?.searchParams.get("period")).toBe("1month");
    expect(pages).toHaveLength(1);
    expect(pages[0]?.nextOffset).toBeNull();
    expect(pages[0]?.items[0]).toMatchObject({
      kind: "track",
      track: {
        service: "lastfm",
        id: "track-1",
        durationMs: 243_000,
        artists: ["M83"],
      },
    });
  });

  it("asks for the overall ranking for the all-time range", async () => {
    const mock = responses([
      Response.json({
        topartists: {
          artist: [{ name: "M83", mbid: "artist-1", image: [] }],
          "@attr": { page: "1", totalPages: "1", total: "1" },
        },
      }),
    ]);

    const source = Option.getOrThrow(service().top);

    const pages = await collect(
      source.top(connection, { kind: "artists", range: "alltime", limit: 5 }),
    );

    expect(requestUrls(mock)[0]?.searchParams.get("period")).toBe("overall");
    expect(pages[0]?.items[0]).toMatchObject({
      kind: "artist",
      artist: { id: "artist-1", name: "M83" },
    });
  });
});

describe("loved tracks", () => {
  it("reads them as liked library items", async () => {
    responses([
      Response.json({
        lovedtracks: {
          track: [track()],
          "@attr": { page: "1", totalPages: "1", total: "1" },
        },
      }),
    ]);

    const reader = Option.getOrThrow(service().libraryRead);

    const pages = await collect(reader.likedTracks(connection));

    expect(pages).toHaveLength(1);
    expect(pages[0]?.[0]).toMatchObject({
      addedAt: new Date(1_700_000_000_000).toISOString(),
      track: { title: "Midnight City" },
    });
  });

  it("loves a track with a signed form post", async () => {
    const mock = responses([Response.json({ status: "ok" })]);

    const writer = Option.getOrThrow(service().libraryWrite);
    const ref = {
      service: "lastfm" as const,
      id: "track-1",
      title: "Midnight City",
      artists: ["M83"],
    };

    await Effect.runPromise(writer.likeTracks(connection, [ref]));

    const request = mock.mock.calls[0]?.[0];

    expect(request?.method).toBe("POST");
    const body = new URLSearchParams(await request?.text());

    expect(body.get("method")).toBe("track.love");
    expect(body.get("track")).toBe("Midnight City");
    expect(body.get("artist")).toBe("M83");
    expect(body.get("sk")).toBe("session-key");
    expect(body.get("api_sig")).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("failures", () => {
  it("maps the rate-limit error code to ServiceRateLimited", async () => {
    responses([
      Response.json(
        { error: 29, message: "Rate limit exceeded" },
        { status: 403, headers: { "Retry-After": "2" } },
      ),
    ]);

    const failure = await failureOf(
      Effect.runPromise(service().auth.identity("session-key")),
    );

    expect(failure).toMatchObject({
      _tag: "ServiceRateLimited",
      retryAfterMs: 2000,
    });
  });

  it("maps an invalid session key to ServiceUnauthorized", async () => {
    responses([
      Response.json(
        { error: 9, message: "Invalid session key" },
        { status: 403 },
      ),
    ]);

    const failure = await failureOf(
      Effect.runPromise(service().auth.identity("session-key")),
    );

    expect(failure).toMatchObject({
      _tag: "ServiceUnauthorized",
      service: "lastfm",
    });
  });

  it("reports any other error code as an upstream failure", async () => {
    responses([
      Response.json(
        { error: 6, message: "Invalid parameters" },
        { status: 400 },
      ),
    ]);

    const failure = await failureOf(
      Effect.runPromise(service().auth.identity("session-key")),
    );

    expect(failure).toMatchObject({
      _tag: "ServiceUpstreamError",
      status: 400,
      message: "Last.fm error 6: Invalid parameters",
    });
  });
});

describe("capabilities", () => {
  it("matches the capability table", () => {
    expect(service().capabilities).toEqual(CAPABILITIES.lastfm);
  });
});
