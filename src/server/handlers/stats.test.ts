import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql/SqlClient";
import { HttpRouter, HttpServer } from "effect/http";
import { HttpApiBuilder, HttpApiError } from "effect/http-api";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  Api,
  type ListeningInsights,
  type WeeklyHistory,
  type WeeklyInsights,
} from "~/api";

import { AccountGroupLive, SessionGroupLive } from "../api";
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
  StatsGroupLive,
  type RankingsResolver,
  type StatsAccountResolver,
} from "./stats";
import { ProfileService } from "../profiles";
import { Identities } from "../db/identities";
import { Session } from "../session";
import { Spotify } from "../spotify";
import { SyncQueue } from "../sync/scheduler";
import { Tracking } from "../tracking";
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
) => {
  const apiLayer = HttpApiBuilder.layer(Api).pipe(
    Layer.provide(AccountGroupLive),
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
      StatsGroupLive(resolveAccount, rankings).pipe(Layer.provide(userStores)),
    ),
    Layer.provide(ProfileGroupLive({}, resolveAccount)),
    Layer.provide(ConnectionsGroupLive({}, resolveAccount)),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProfileService, {}),
        Layer.mock(Spotify, {}),
        Layer.mock(Tracking, {}),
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
let request: (path: string) => Promise<Response> = async () => new Response();

const use = (
  resolveAccount?: StatsAccountResolver,
  rankings?: RankingsResolver,
) => {
  const built = handlerFor(resolveAccount, rankings);
  dispose = built.dispose;
  // The generic layer keeps requirements from handlers this test never calls.
  request = (path) =>
    (built.handler as (request: Request) => Promise<Response>)(
      new Request(`http://spotistats.test${path}`),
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
    expect(await response.text()).toContain("store unavailable");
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
