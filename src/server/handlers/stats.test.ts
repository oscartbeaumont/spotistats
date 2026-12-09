import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  Api,
  UpstreamError,
  type ListeningInsights,
  type WeeklyHistory,
  type WeeklyInsights,
} from "~/api";

import { SessionGroupLive } from "../api";
import { Accounts } from "../db/accounts";
import { ImportGroupLive } from "../imports/api";
import { JobGroupLive } from "../jobs/api";
import { JobHubs } from "../jobs/hub";
import { Jobs } from "../jobs/jobs";
import { ConfigGroupLive } from "./config";
import { ConnectionsGroupLive } from "./connections";
import { MergeGroupLive } from "./merge";
import { ProfileGroupLive } from "./profiles";
import {
  createHistoryExportRoutes,
  StatsGroupLive,
  type ArtistImageResolver,
  type ExportPage,
  type ExportStore,
  type RankingsResolver,
  type StatsAccountResolver,
} from "./stats";
import { ProfileService } from "../profiles";
import { Identities } from "../db/identities";
import { Session } from "../session";
import { SyncQueue } from "../sync/scheduler";
import { UserStores } from "../userStore/client";
import type { UserStore } from "../userStore/UserStore";
import { TransferGroupTestLive } from "./testTransferGroup";
import { BackupGroupTestLive } from "./testBackupGroup";

const emptyInsights = (): ListeningInsights => ({
  generatedAt: 1,
  totals: {
    listens: 0,
    tracks: 0,
    artists: 0,
    listeningMs: 0,
    activeDays: 0,
    newTracks: 0,
    firstPlayedAtMs: null,
    lastPlayedAtMs: null,
  },
  streak: { current: 0, longest: 0, longestEndedOn: null },
  hours: Array.from({ length: 24 }, () => 0),
  weekdays: Array.from({ length: 7 }, () => 0),
  trend: [],
  trendUnit: "day",
  topTracks: [],
  topArtists: [],
  onePlayTracks: 0,
  lateNightListens: 0,
  busiestDay: null,
});

const emptyWeeks = (): WeeklyHistory => ({ weeks: [], hasMore: false });

const play = {
  track: {
    service: "spotify" as const,
    id: "sp-1",
    title: "Midnight City",
    artists: ["M83"],
    album: "Hurry Up",
    durationMs: 180_000,
    isrc: "USRC17607839",
    imageUrl: null,
    url: "https://open.spotify.com/track/sp-1",
  },
  source: "spotify",
  sourcePlayId: "sp-1",
  playedAtMs: 1_800_000_000_000,
  msPlayed: null,
  precision: "exact" as const,
};

const stub = {
  insights: vi.fn(async () => emptyInsights()),
  weeklyHistory: vi.fn(async () => emptyWeeks()),
  weeklyInsights: vi.fn(async (): Promise<WeeklyInsights | null> => null),
  top: vi.fn(async () => ({
    kind: "tracks" as const,
    source: "history" as const,
    rows: [],
    hasMore: false,
    nextOffset: null,
    total: 0,
  })),
  recent: vi.fn(async () => []),
  exportPlays: vi.fn(
    async (): Promise<{ rows: (typeof play)[]; nextCursor: number | null }> => ({
      rows: [play],
      nextCursor: null,
    }),
  ),
};

const userStores = Layer.succeed(UserStores, {
  // A Durable Object stub carries a platform brand and disposer the double has
  // no way to provide; the handlers only call the RPC methods it implements.
  // oxlint-disable-next-line quality/no-chained-type-assertions -- platform stub brand
  forAccount: () => stub as unknown as DurableObjectStub<UserStore>,
});

/** A resolver the ranking tests must never reach. */
const unreachableRankings: RankingsResolver = () =>
  Effect.die("the ranking resolver should not be called");

const handlerFor = (
  resolveAccount: StatsAccountResolver = () => Effect.succeed("account-1"),
  rankings?: RankingsResolver,
  artistImages?: ArtistImageResolver,
) => {
  const apiLayer = HttpApiBuilder.layer(Api).pipe(
    Layer.provide(ConfigGroupLive({})),
    Layer.provide(SessionGroupLive({})),
    Layer.provide(MergeGroupLive({ TOKEN_ENCRYPTION_KEY: "test-merge-secret" })),
    Layer.provide(JobGroupLive({ PUBLIC_ORIGIN: "http://spotistats.test" })),
    Layer.provide(TransferGroupTestLive),
    Layer.provide(BackupGroupTestLive),
    Layer.provide(
      ImportGroupLive({ FLAGS_OVERRIDE: '{"feature-file-imports":false}' }),
    ),
    Layer.provide(
      StatsGroupLive(resolveAccount, rankings, artistImages).pipe(
        Layer.provide(userStores),
      ),
    ),
    Layer.provide(ProfileGroupLive({}, resolveAccount)),
    Layer.provide(ConnectionsGroupLive({}, resolveAccount)),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProfileService, {}),
        Layer.mock(Session, {}),
        Layer.mock(Identities, {}),
        Layer.mock(Jobs, {}),
        Layer.mock(Accounts, {}),
        Layer.succeed(SyncQueue, { enqueue: () => Effect.succeed(0) }),
        Layer.mock(JobHubs, {
          forJob: () => {
            throw new Error("not used in this test");
          },
        }),
        Layer.succeed(SqlClient, {} as SqlClient),
        userStores,
      ),
    ),
    Layer.provide(HttpServer.layerServices),
  );

  return HttpRouter.toWebHandler(apiLayer);
};

let dispose: (() => Promise<void>) | null = null;
let request: (path: string, init?: RequestInit) => Promise<Response> = async () =>
  new Response();

const use = (
  resolveAccount?: StatsAccountResolver,
  rankings?: RankingsResolver,
  artistImages?: ArtistImageResolver,
) => {
  const built = handlerFor(resolveAccount, rankings, artistImages);
  dispose = built.dispose;
  // The generic layer keeps requirements from handlers this test never calls.
  request = (path, init) =>
    (built.handler as (request: Request) => Promise<Response>)(
      new Request(`http://spotistats.test${path}`, init),
    );
};

afterEach(async () => {
  vi.clearAllMocks();
  await dispose?.();
  dispose = null;
});

describe("GET /api/stats/insights", () => {
  it("passes the range and window through to the account's store", async () => {
    use();

    const response = await request(
      "/api/stats/insights?range=custom&from=2026-10-01&to=2026-10-31",
    );

    expect(response.status).toBe(200);
    expect(stub.insights).toHaveBeenCalledWith({
      range: "custom",
      fromDay: "2026-10-01",
      toDay: "2026-10-31",
    });
    expect(await response.json()).toMatchObject({ totals: { listens: 0 } });
  });

  it("defaults to all time", async () => {
    use();

    await request("/api/stats/insights");

    expect(stub.insights).toHaveBeenCalledWith({
      range: "all",
      fromDay: null,
      toDay: null,
    });
  });

  it("rejects an unknown range", async () => {
    use();

    const response = await request("/api/stats/insights?range=forever");

    expect(response.status).toBe(400);
    expect(stub.insights).not.toHaveBeenCalled();
  });

  it("returns a typed 401 without a session", async () => {
    use(() => Effect.fail(new HttpApiError.Unauthorized({})));

    const response = await request("/api/stats/insights");

    expect(response.status).toBe(401);
    expect(stub.insights).not.toHaveBeenCalled();
  });

  it("maps a store failure to a 502", async () => {
    stub.insights.mockRejectedValueOnce(new Error("store unavailable"));
    use();

    const response = await request("/api/stats/insights");

    expect(response.status).toBe(502);
    const body = await response.text();

    expect(body).toContain("Failed to read listening insights");
    expect(body).not.toContain("store unavailable");
  });
});

describe("GET /api/stats/weeks", () => {
  it("pages older weeks from a cursor", async () => {
    use();

    const response = await request("/api/stats/weeks?cursor=2026-10-05&limit=6");

    expect(response.status).toBe(200);
    expect(stub.weeklyHistory).toHaveBeenCalledWith({
      cursor: "2026-10-05",
      limit: 6,
    });
  });

  it("clamps the page size", async () => {
    use();

    await request("/api/stats/weeks?limit=1000");

    expect(stub.weeklyHistory).toHaveBeenCalledWith({ cursor: null, limit: 52 });
  });

  it("rejects a malformed cursor", async () => {
    use();

    const response = await request("/api/stats/weeks?cursor=yesterday");

    expect(response.status).toBe(400);
    expect(stub.weeklyHistory).not.toHaveBeenCalled();
  });

  it("returns the complete week", async () => {
    const insights = emptyInsights();
    stub.weeklyInsights.mockResolvedValueOnce({
      weekStart: "2026-10-05",
      weekEnd: "2026-10-11",
      isPartial: false,
      insights,
    });
    use();

    const response = await request("/api/stats/weeks/2026-10-05");

    expect(response.status).toBe(200);
    expect(stub.weeklyInsights).toHaveBeenCalledWith("2026-10-05");
    expect(await response.json()).toMatchObject({ weekStart: "2026-10-05" });
  });

  it("returns 400 for a day that is not a Monday", async () => {
    use();

    const response = await request("/api/stats/weeks/2026-10-07");

    expect(response.status).toBe(400);
  });
});

describe("GET /api/stats/top/:kind", () => {
  it("clamps paging and defaults to the history ranking", async () => {
    use();

    const response = await request(
      "/api/stats/top/tracks?range=30d&limit=500&offset=-5",
    );

    expect(response.status).toBe(200);
    expect(stub.top).toHaveBeenCalledWith({
      kind: "tracks",
      range: "30d",
      fromDay: null,
      toDay: null,
      limit: 100,
      offset: 0,
    });
  });

  it("rejects an unknown kind", async () => {
    use();

    const response = await request("/api/stats/top/podcasts");

    expect(response.status).toBe(400);
  });
});

describe("GET /api/stats/top native rankings", () => {
  it("maps the page range and source onto the ranking resolver", async () => {
    const calls: Parameters<RankingsResolver>[0][] = [];
    const rankings: RankingsResolver = (request) =>
      Effect.sync(() => {
        calls.push(request);

        return {
          kind: request.kind,
          source: request.source,
          rows: [],
          hasMore: false,
          nextOffset: null,
          total: null,
        };
      });

    use(undefined, rankings);

    const response = await request(
      "/api/stats/top/tracks?range=6m&source=spotify&limit=12&offset=24",
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ source: "spotify" });
    expect(calls).toEqual([
      {
        accountId: "account-1",
        source: "spotify",
        kind: "tracks",
        range: "6months",
        limit: 12,
        offset: 24,
      },
    ]);
    // A ranking read never reaches the account's store.
    expect(stub.top).not.toHaveBeenCalled();
  });

  it("rejects a one-year ranking because services do not offer it", async () => {
    use(undefined, unreachableRankings);

    const response = await request(
      "/api/stats/top/artists?range=1y&source=lastfm",
    );

    expect(response.status).toBe(400);
  });

  it("rejects a ranking source when this build has no resolver", async () => {
    use();

    const response = await request(
      "/api/stats/top/albums?range=30d&source=spotify",
    );

    expect(response.status).toBe(400);
  });
});

describe("GET /api/stats/recent", () => {
  it("clamps the limit", async () => {
    use();

    await request("/api/stats/recent?limit=500");

    expect(stub.recent).toHaveBeenCalledWith(100);
  });
});

const postArtistImages = (body: unknown) =>
  request("/api/stats/artist-images", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("POST /api/stats/artist-images", () => {
  it("resolves portraits for the trimmed, de-duplicated names", async () => {
    const calls: Parameters<ArtistImageResolver>[0][] = [];
    const resolver: ArtistImageResolver = (request) =>
      Effect.sync(() => {
        calls.push(request);

        return request.names.map((name) => ({
          name,
          imageUrl: `https://img.test/${encodeURIComponent(name)}.jpg`,
        }));
      });

    use(undefined, undefined, resolver);

    const response = await postArtistImages({
      names: ["  Artist A  ", "Artist B", "   "],
    });

    expect(response.status).toBe(200);
    expect(calls).toEqual([
      {
        accountId: "account-1",
        names: ["Artist A", "Artist B"],
      },
    ]);
    expect(await response.json()).toEqual({
      images: [
        {
          name: "Artist A",
          imageUrl: "https://img.test/Artist%20A.jpg",
        },
        {
          name: "Artist B",
          imageUrl: "https://img.test/Artist%20B.jpg",
        },
      ],
    });
  });

  it("returns no portraits when this build has no resolver", async () => {
    use();

    const response = await postArtistImages({ names: ["Artist A"] });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ images: [] });
  });

  it("keeps the request successful when the resolver defects", async () => {
    use(undefined, undefined, () => Effect.die(new Error("lookup exploded")));

    const response = await postArtistImages({ names: ["Artist A"] });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ images: [] });
  });

  it("drops an unsafe image URL rather than sending it to the page", async () => {
    use(undefined, undefined, (request) =>
      Effect.succeed(
        request.names.map((name) => ({
          name,
          imageUrl: "javascript:alert(1)",
        })),
      ),
    );

    const response = await postArtistImages({ names: ["Artist A"] });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ images: [] });
  });

  it("rejects an empty list, too many names and an over-long name", async () => {
    use();

    expect((await postArtistImages({ names: [] })).status).toBe(400);
    expect(
      (
        await postArtistImages({
          names: Array.from({ length: 51 }, (_, index) => `Artist ${index}`),
        })
      ).status,
    ).toBe(400);
    expect(
      (await postArtistImages({ names: ["x".repeat(201)] })).status,
    ).toBe(400);
  });
});

describe("GET /api/stats/export", () => {
  it("returns every play as JSON", async () => {
    use();

    const response = await request("/api/stats/export.json");

    expect(response.status).toBe(200);
    expect(stub.exportPlays).toHaveBeenCalledWith(null, 500);
    expect(await response.json()).toMatchObject({
      playCount: 1,
      plays: [{ sourcePlayId: "sp-1" }],
    });
  });

  it("pages until the store runs out", async () => {
    stub.exportPlays
      .mockResolvedValueOnce({ rows: [play], nextCursor: 7 })
      .mockResolvedValueOnce({ rows: [play], nextCursor: null });
    use();

    const response = await request("/api/stats/export.json");

    expect(stub.exportPlays).toHaveBeenNthCalledWith(2, 7, 500);
    expect(await response.json()).toMatchObject({ playCount: 2 });
  });

  it("bounds the in-memory API copy instead of buffering forever", async () => {
    // The raw routes stream; a caller that reaches the HttpApi directly gets a
    // fixed ceiling rather than taking the isolate down with the history.
    for (let page = 0; page < 40; page += 1) {
      stub.exportPlays.mockResolvedValueOnce({ rows: [play], nextCursor: page + 1 });
    }
    use();

    const response = await request("/api/stats/export.json");

    expect(response.status).toBe(502);
    expect(stub.exportPlays).toHaveBeenCalledTimes(40);
    expect(await response.text()).toContain("too large to prepare here");
  });

  it("returns CSV with a header and one row per play", async () => {
    use();

    const response = await request("/api/stats/export.csv");
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(body.startsWith("Played At (UTC),Title")).toBe(true);
    expect(body).toContain("Midnight City");
    expect(body.trimEnd().split("\n")).toHaveLength(2);
  });
});

const manyPlays = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    ...play,
    sourcePlayId: `sp-${index}`,
    playedAtMs: play.playedAtMs + index,
    track: { ...play.track, id: `sp-${index}`, title: `Track ${index}` },
  }));

/** Serves `plays` in pages and records every cursor it was asked for. */
const pagedStore = (plays: readonly ExportPage["rows"][number][]) => {
  const cursors: (number | null)[] = [];

  return {
    cursors,
    store: {
      exportPlays: async (
        cursor: number | null,
        limit: number,
      ): Promise<ExportPage> => {
        cursors.push(cursor);

        const start = cursor ?? 0;
        const rows = plays.slice(start, start + limit);
        const next = start + rows.length;

        return { rows, nextCursor: next < plays.length ? next : null };
      },
    },
  };
};

const routeFor = (store: ExportStore) =>
  createHistoryExportRoutes({
    resolveAccount: () => Effect.succeed("account-1"),
    store: () => store,
  });

const requestExport = async (
  route: ReturnType<typeof createHistoryExportRoutes>,
  path: string,
  method = "GET",
): Promise<Response> => {
  const response = await route.handle(
    new Request(`http://spotistats.test${path}`, { method }),
  );

  expect(response).not.toBeNull();

  return response as Response;
};

describe("the streaming history export", () => {
  it("streams more than two pages of CSV without buffering them first", async () => {
    const plays = manyPlays(1_201);
    const { store, cursors } = pagedStore(plays);
    const response = await requestExport(routeFor(store), "/api/stats/export.csv");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toContain(
      "spotistats-plays.csv",
    );
    expect(response.body).not.toBeNull();

    // Reading one pull at a time sees a chunk per row, which is what proves
    // the body is produced incrementally rather than encoded in one string.
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let body = "";
    let chunks = 0;

    for (;;) {
      const next = await reader?.read();

      if (next === undefined || next.done) break;

      body += decoder.decode(next.value, { stream: true });
      chunks += 1;
    }

    expect(chunks).toBeGreaterThanOrEqual(1_202);
    expect(cursors).toEqual([null, 500, 1_000]);
    expect(body.startsWith("Played At (UTC),Title")).toBe(true);
    expect(body.trimEnd().split("\n")).toHaveLength(1 + plays.length);
    expect(body).toContain(",Track 1200,");
  });

  it("streams the JSON export in the contract's shape", async () => {
    const plays = manyPlays(1_201);
    const { store, cursors } = pagedStore(plays);
    const response = await requestExport(
      routeFor(store),
      "/api/stats/export.json",
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("content-disposition")).toContain(
      "spotistats-plays.json",
    );

    const body = await response.text();
    const decoded = JSON.parse(body) as {
      exportedAt: number;
      playCount: number;
      plays: { sourcePlayId: string }[];
    };

    expect(cursors).toEqual([null, 500, 1_000]);
    expect(decoded.playCount).toBe(plays.length);
    expect(decoded.plays).toHaveLength(plays.length);
    expect(decoded.plays[0]?.sourcePlayId).toBe("sp-0");
    expect(decoded.plays.at(-1)?.sourcePlayId).toBe("sp-1200");
    expect(new Date(decoded.exportedAt).getTime()).toBeGreaterThan(0);
  });

  it("answers 401 before reading the store when there is no session", async () => {
    const { store, cursors } = pagedStore(manyPlays(1));
    const route = createHistoryExportRoutes({
      resolveAccount: () => Effect.succeed(null),
      store: () => store,
    });
    const response = await requestExport(route, "/api/stats/export.csv");

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ _tag: "Unauthorized" });
    expect(cursors).toEqual([]);
  });

  it("maps a session lookup failure to a 502", async () => {
    const { store } = pagedStore(manyPlays(1));
    const route = createHistoryExportRoutes({
      resolveAccount: () =>
        Effect.fail(
          new UpstreamError({
            service: "database",
            message: "Session lookup failed",
            status: null,
          }),
        ),
      store: () => store,
    });
    const response = await requestExport(route, "/api/stats/export.json");

    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("Session lookup failed");
  });

  it("fails the body when a later page cannot be read", async () => {
    let calls = 0;
    const route = createHistoryExportRoutes({
      resolveAccount: () => Effect.succeed("account-1"),
      store: () => ({
        exportPlays: async (): Promise<ExportPage> => {
          calls += 1;

          if (calls === 1) {
            return { rows: [play], nextCursor: 1 };
          }

          throw new Error("the store went away");
        },
      }),
    });
    const response = await requestExport(route, "/api/stats/export.csv");

    expect(response.status).toBe(200);
    await expect(response.text()).rejects.toThrow();
  });

  it("leaves every other path and method to the HttpApi", async () => {
    const route = routeFor(pagedStore(manyPlays(1)).store);

    expect(
      await route.handle(
        new Request("http://spotistats.test/api/stats/insights"),
      ),
    ).toBeNull();
    expect(
      await route.handle(
        new Request("http://spotistats.test/api/stats/export.csv", {
          method: "POST",
        }),
      ),
    ).toBeNull();
  });
});
