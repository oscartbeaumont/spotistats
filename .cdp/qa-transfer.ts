import assert from "node:assert/strict";

import type { WebSocketRoute } from "playwright-core";

import { assertNoHorizontalOverflow, setFontScale, signIn } from "./fixtures.ts";

/**
 * The transfer wizard and job page, with every upstream answer stubbed.
 *
 * Nothing reaches Spotify or YouTube: `page.route` serves the session's
 * connections, the source library, the job record and its item pages, and
 * `page.routeWebSocket` stands in for the JobHub so a step can advance a job
 * from matching to review to done without a workflow.
 */

const jobId = "01JQZ7M4Y3W9K5C2N8B6V4X1RA";
const failedJobId = "01JQZ7M4Y3W9K5C2N8B6V4X2ZZ";
const now = Date.UTC(2026, 11, 8, 21, 0, 0);

/** The JobHub stand-in, set when the page opens its socket. */
let hub: WebSocketRoute | null = null;

/* ------------------------------------------------------------------ fixtures */

const capabilities = (library: Record<string, string>) => ({
  signIn: true,
  history: { api: "exact", backfill: false, fileImport: true },
  nowPlaying: false,
  topLists: "none",
  library: {
    playlists: "readwrite",
    likedTracks: "readwrite",
    savedAlbums: "readwrite",
    followedArtists: "readwrite",
    ...library,
  },
  catalog: { isrc: true, search: true },
  writeBatch: "batch",
});

const identity = (service: string, overrides: Record<string, unknown> = {}) => ({
  id: `identity-${service}`,
  service,
  externalUserId: `ext-${service}`,
  displayName: "Dana Lopez",
  email: service === "apple-music" ? "danalopez@fastmail.com" : null,
  emailVerified: service === "apple-music",
  avatarUrl: null,
  scopes: "",
  status: "active",
  historySync: "on",
  historyConsentedAt: now - 86_400_000,
  lastSyncAt: now - 120_000,
  lastError: null,
  createdAt: now - 90 * 86_400_000,
  ...overrides,
});

const session = {
  account: {
    id: "account-dana",
    displayName: "Dana Lopez",
    avatarUrl: null,
    timezone: "Australia/Melbourne",
    createdAt: now - 90 * 86_400_000,
    updatedAt: now - 86_400_000,
  },
  identities: [
    identity("spotify", {
      scopes:
        "user-read-recently-played user-library-read playlist-read-private playlist-modify-private playlist-modify-public user-library-modify user-follow-modify ugc-image-upload",
    }),
    identity("apple-music"),
    // The write scope YouTube needs, so Start does not leave for a consent
    // screen; Last.fm is the connected service that still needs permission.
    identity("youtube-music", {
      scopes:
        "https://www.googleapis.com/auth/youtube.readonly https://www.googleapis.com/auth/youtube",
    }),
    identity("lastfm", { scopes: "" }),
  ],
  flags: {
    services: {
      spotify: { enabled: true, capabilities: capabilities({}) },
      "apple-music": {
        enabled: true,
        capabilities: capabilities({ followedArtists: "none" }),
      },
      "youtube-music": {
        enabled: true,
        capabilities: capabilities({ savedAlbums: "none" }),
      },
      lastfm: {
        enabled: true,
        capabilities: capabilities({
          playlists: "none",
          savedAlbums: "none",
          followedArtists: "none",
          likedTracks: "readwrite",
        }),
      },
      soundcloud: { enabled: false, capabilities: capabilities({}) },
    },
    features: {
      "feature-transfers": true,
      "feature-public-profiles": false,
      "feature-file-imports": true,
    },
  },
};

const playlists = [
  "Late night drive",
  "Kitchen radio",
  "Slow Season",
  "Focus, no words",
  "Sunday morning",
  "Mira Vale deep cuts",
  "Northbound live",
  "Paper Satellites",
].map((name, index) => ({
  service: "spotify",
  id: `playlist-${index}`,
  name,
  description: null,
  public: false,
  collaborative: false,
  ownedByUser: true,
  trackCount: 48 - index * 4,
  imageUrl: null,
  url: null,
}));

const sourceList = {
  service: "spotify",
  playlists,
  counts: { likedTracks: 1240, savedAlbums: 38, followedArtists: 96 },
};

const track = (service: string) => (id: string, title: string, artist: string, album: string, durationMs = 228_000) => ({
  service,
  id,
  title,
  artists: [artist],
  album,
  durationMs,
  imageUrl: null,
  url: null,
  isrc: null,
});

const spotifyTrack = track("spotify");
const youtubeTrack = track("youtube-music");

const item = (
  id: number,
  itemKey: string,
  status: string,
  source: unknown,
  chosen: unknown,
  candidates: readonly unknown[] = [],
) => ({ id, itemKey, status, source, chosen, candidates });

const sourceOf = (t: unknown, itemKey = "playlist-0") => ({
  itemKey,
  kind: "playlist",
  track: t,
  addedAt: null,
});

const reviewSource = [
  spotifyTrack("s1", "Night Bus Home", "Northbound", "Northbound", 280_000),
  spotifyTrack("s2", "Sunday Static", "Mira Vale", "Single", 182_000),
  spotifyTrack("s3", "Tape Hiss", "Soft Static", "Soft Static", 161_000),
];

const reviewCandidates = [
  [
    youtubeTrack("y1", "Night Bus Home (Live)", "Northbound", "live album", 280_000),
    youtubeTrack("y2", "Night Bus Home", "Northbound", "Northbound", 279_000),
  ],
  [
    youtubeTrack("y3", "Sunday Static", "Mira Vale", "single", 183_000),
    youtubeTrack("y4", "Sunday Static (Remastered)", "Mira Vale", "single", 184_000),
  ],
  [youtubeTrack("y5", "Tape Hiss (Demo)", "Soft Static", "2019", 160_000)],
];

/** Source track, then the target's own listing of it: confidence varies. */
const matchedNames: ReadonlyArray<readonly [string, string, number, string, number]> = [
  ["Neon Hours", "Low Season", 228_000, "Neon Hours", 232_000],
  ["Paper Satellites", "Paper Satellites", 252_000, "Paper Satellites (Official Audio)", 252_000],
  ["Soft Static", "Mira Vale", 201_000, "Soft Static (Remastered)", 203_000],
  ["Afterimage", "Soft Static", 178_000, "Afterimage", 178_000],
  ["Night Bus Home", "Northbound", 280_000, "Night Bus Home (Live)", 298_000],
  ["Late Reply", "Neon Hours", 182_000, "Late Reply", 182_000],
];

const matched = matchedNames.map(
  ([title, artist, ms, chosenTitle, chosenMs], index) => {
    const source = spotifyTrack(`m${index}`, title, artist, artist, ms);
    const chosen = youtubeTrack(`my${index}`, chosenTitle, artist, artist, chosenMs);

    return item(index + 10, `playlist-1#${index}`, "matched", sourceOf(source), chosen, [chosen]);
  },
);

const reviewItems = reviewSource.map((t, index) =>
  item(
    index + 1,
    `playlist-0#${index}`,
    "review",
    sourceOf(t),
    reviewCandidates[index]?.[0] ?? null,
    reviewCandidates[index] ?? [],
  ),
);

const missingItems = [
  item(
    4,
    "playlist-0#3",
    "missing",
    sourceOf(spotifyTrack("s4", "Blue Hour", "Paper Satellites", "Paper Satellites", 235_000)),
    null,
    [],
  ),
];

const writtenItems = [0, 1, 2].map((index) =>
  item(index + 20, `written-${index}`, "written", matched[index]?.source, matched[index]?.chosen),
);

const skippedItems = [0, 1].map((index) =>
  item(index + 30, `skipped-${index}`, "skipped", matched[index]?.source, null),
);

const failedItems = [0, 1].map((index) =>
  item(index + 40, `failed-${index}`, "failed", matched[index]?.source, null, []),
);

const failedRow = (index: number) => ({
  track: spotifyTrack(`f${index}`, `Unmatched ${index + 1}`, "Focus", "Focus", 200_000),
  reason: "No match was found.",
});

const result = {
  items: [
    { kind: "playlist", key: "playlist-0", name: "Late night drive", url: "https://music.youtube.com/playlist?list=late-night", targetId: "late-night", added: 48, skipped: 0, failed: [] },
    { kind: "playlist", key: "playlist-1", name: "Kitchen radio", url: "https://music.youtube.com/playlist?list=kitchen", targetId: "kitchen", added: 32, skipped: 0, failed: [] },
    { kind: "playlist", key: "playlist-2", name: "Slow Season", url: "https://music.youtube.com/playlist?list=slow-season", targetId: "slow-season", added: 61, skipped: 0, failed: [] },
    {
      kind: "playlist",
      key: "playlist-3",
      name: "Focus, no words",
      url: "https://music.youtube.com/playlist?list=focus",
      targetId: "focus",
      added: 50,
      skipped: 0,
      failed: Array.from({ length: 24 }, (_, index) => failedRow(index)),
    },
    { kind: "liked-tracks", key: "liked-tracks", name: "Liked songs", url: null, targetId: null, added: 0, skipped: 36, failed: [] },
  ],
  added: 191,
  skipped: 36,
  failed: 24,
  reportUrl: `/api/jobs/${jobId}/report`,
};

const transferParams = {
  source: { type: "service", service: "spotify" },
  target: "youtube-music",
  items: { playlists: "all", likedTracks: true, savedAlbums: true, followedArtists: true },
  autoAccept: true,
  playlistPrefix: "Moved from Spotify —",
};

const snapshot = (overrides: Record<string, unknown> = {}) => ({
  status: "running",
  phase: "matching",
  progress: { done: 412, total: 664 },
  needsReview: null,
  quotaWait: null,
  done: null,
  failed: null,
  updatedAt: now,
  ...overrides,
});

const record = (overrides: Record<string, unknown> = {}) => ({
  id: jobId,
  kind: "transfer",
  status: "running",
  params: transferParams,
  progress: snapshot(),
  result: null,
  error: null,
  resultSeen: false,
  createdAt: now - 120_000,
  updatedAt: now,
  finishedAt: null,
  ...overrides,
});

const failedError =
  "Spotify stopped answering after 412 tracks: it refused 6 requests in a row.";

const otherJobId = "01JQZ7M4Y3W9K5C2N8B6V4X9AA";
const secondJobId = "01JQZ7M4Y3W9K5C2N8B6V4X9BB";
const unseenJobId = "01JQZ7M4Y3W9K5C2N8B6V4X8EEN";

/** What GET /api/jobs answers: the badge, the 409 list and the toast read it. */
let feed: Record<string, unknown>[] = [
  record({ id: secondJobId, status: "writing", params: { ...transferParams, target: "youtube-music" } }),
  record({
    id: otherJobId,
    status: "needs_review",
    params: {
      ...transferParams,
      source: { type: "service", service: "apple-music" },
      target: "spotify",
    },
  }),
];

/** The first Start press hits the two-job limit, the second goes through. */
let conflictPending = true;

const jobs = new Map<string, { record: Record<string, unknown>; items: readonly unknown[]; snapshot: Record<string, unknown> }>([
  [
    jobId,
    {
      record: record(),
      items: [
        ...reviewItems,
        ...missingItems,
        ...matched,
        ...writtenItems,
        ...skippedItems,
        ...failedItems,
      ],
      snapshot: snapshot(),
    },
  ],
  [
    failedJobId,
    {
      record: record({
        id: failedJobId,
        status: "failed",
        progress: snapshot({
          status: "failed",
          phase: "writing",
          progress: { done: 412, total: 664 },
          failed: { error: failedError, reason: null },
        }),
        error: failedError,
        finishedAt: now - 60_000,
      }),
      items: [...matched, ...writtenItems, ...skippedItems, ...failedItems],
      snapshot: snapshot({
        status: "failed",
        phase: "writing",
        failed: { error: failedError, reason: null },
      }),
    },
  ],
]);

/* -------------------------------------------------------------------- stubs */

const reply = (route: any, body: unknown, status = 200) =>
  route.fulfill({
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
    headers: { "cache-control": "no-store" },
  });

const pageOf = (state: { items: readonly any[] }, query: URLSearchParams) => {
  const status = query.get("status");
  const order = query.get("order") ?? "asc";
  const limit = Math.min(Number(query.get("limit") ?? "100") || 100, 500);
  const rows = (status === null ? state.items : state.items.filter((row) => row.status === status)) as any[];
  const page = (order === "desc" ? [...rows].reverse() : rows).slice(0, limit);

  return { items: page, nextCursor: null, total: rows.length };
};

const stubApi = async (page: any) => {
  // A predicate, not a glob: "**/api/**" would also match the dev server's
  // module URLs like /src/api/index.ts and hand the app "{}" as source.
  await page.route(
    (url: URL) => url.pathname.startsWith("/api/"),
    (route: any) => {
    const url = new URL(route.request().url(), "http://localhost");
    const method = route.request().method();
    const path = url.pathname;

    if (path === "/api/session" && method === "GET") return reply(route, session);

    if (path === "/api/jobs" && method === "GET") return reply(route, { jobs: feed });

    if (path === "/api/uploads" && method === "POST") {
      return reply(route, {
        uploadId: "upload-1",
        filename: "spotistats-spotify-2026-12-01.zip",
        bytes: 2_048_000,
        source: { service: "spotify", displayName: "Dana Lopez" },
        createdAt: "2026-12-01T09:00:00.000Z",
        counts: { playlists: 4, likedTracks: 120, savedAlbums: 8, followedArtists: 12, history: 0 },
      });
    }
    if (path === "/api/transfers/sources") return reply(route, sourceList);
    if (path === "/api/catalog/search")
      return reply(route, {
        tracks: [
          youtubeTrack("search-1", "Blue Hour", "Paper Satellites", "Paper Satellites", 236_000),
          youtubeTrack("search-2", "Blue Hour (Live)", "Paper Satellites", "live", 238_000),
        ],
      });

    if (path === "/api/transfers" && method === "POST") {
      if (conflictPending) {
        conflictPending = false;

        return reply(
          route,
          {
            _tag: "TooManyActiveJobs",
            message: "You already have 2 transfers running.",
            limit: 2,
          },
          409,
        );
      }

      const state = jobs.get(jobId);

      return state === undefined ? reply(route, { _tag: "NotFound" }, 404) : reply(route, state.record);
    }

    const items = /^\/api\/jobs\/([^/]+)\/items$/.exec(path);

    if (items !== null) {
      const state = jobs.get(items[1] ?? "");

      return state === undefined
        ? reply(route, { _tag: "NotFound" }, 404)
        : reply(route, pageOf(state, url.searchParams));
    }

    const review = /^\/api\/jobs\/([^/]+)\/review$/.exec(path);

    if (review !== null) {
      const state = jobs.get(review[1] ?? "");
      const next = record({
        status: "running",
        progress: snapshot({ status: "running", phase: "writing" }),
      });

      if (state !== undefined) state.record = next;

      return reply(route, next);
    }

    const report = /^\/api\/jobs\/([^/]+)\/report$/.exec(path);

    if (report !== null) {
      return route.fulfill({ status: 200, contentType: "text/csv", body: "playlist,track,status\n" });
    }

    const cancel = /^\/api\/jobs\/([^/]+)\/cancel$/.exec(path);

    if (cancel !== null) {
      const next = record({ status: "cancelled", progress: snapshot({ status: "cancelled" }) });

      return reply(route, next);
    }

    const seen = /^\/api\/jobs\/([^/]+)\/seen$/.exec(path);

    if (seen !== null) {
      const id = seen[1] ?? "";
      const state = jobs.get(id);

      if (state !== undefined) {
        state.record = { ...state.record, resultSeen: true };
      }

      feed = feed.map((row) => (row.id === id ? { ...row, resultSeen: true } : row));

      const updated = state?.record ?? feed.find((row) => row.id === id);

      return updated === undefined
        ? reply(route, { _tag: "NotFound" }, 404)
        : reply(route, updated);
    }

    const job = /^\/api\/jobs\/([^/]+)$/.exec(path);

    if (job !== null) {
      const id = job[1] ?? "";
      const state = jobs.get(id);
      const row = state?.record ?? feed.find((value) => value.id === id);

      return row === undefined ? reply(route, { _tag: "NotFound" }, 404) : reply(route, row);
    }

    return reply(route, { _tag: "NotFound" }, 404);
    },
  );

  await page.routeWebSocket(/\/api\/jobs\/[^/]+\/live/, (ws: WebSocketRoute) => {
    hub = ws;

    const id = new URL(ws.url(), "http://localhost").pathname.split("/")[3] ?? "";
    const state = jobs.get(id);
    const row = state?.record ?? feed.find((value) => value.id === id);
    const stored = (row?.progress ?? null) as Record<string, unknown> | null;

    ws.send(
      JSON.stringify({
        type: "snapshot",
        snapshot: state?.snapshot ?? stored ?? snapshot(),
      }),
    );
  });
};

const send = (message: unknown) => hub?.send(JSON.stringify(message));

/* ------------------------------------------------------------------- the run */

export default {
  title: "QA: transfer wizard, live job progress, review and results",
  baseUrl: "http://127.0.0.1:5333",
  steps: [
    {
      name: "wizard opens on the source step with the connected services",
      run: async (page: any) => {
        await stubApi(page);
        await page.context().clearCookies();
        await signIn(page, { at: "/library/transfer" });

        await page.getByRole("heading", { name: "Where are you moving from?" }).waitFor();
        await page.getByText(/has listening history but no playlists to move/).waitFor();
        await page.getByText("A backup file").first().waitFor();

        assert.equal(await page.locator("#source-spotify-radio").isChecked(), false);
        await assertNoHorizontalOverflow(page, "transfer from");
      },
    },
    {
      name: "the source service is selected and a library-less service explains why",
      run: async (page: any) => {
        await page.locator("label[for='source-spotify-radio']").first().click();
        assert.equal(await page.locator("#source-spotify-radio").isChecked(), true);

        await page.getByText("No library").waitFor();
        await page.getByText("Why?", { exact: true }).first().waitFor();
      },
    },
    {
      name: "the playlist checklist, its search and the selection rail",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Continue" }).click();
        await page.getByRole("heading", { name: "What do you want to move?" }).waitFor();
        await page.getByText("Playlists · 8").waitFor();

        await page.getByLabel("Search your playlists").fill("kitchen");
        await page.getByText("Kitchen radio").waitFor();
        await page.getByLabel("Search your playlists").fill("zzzz");
        await page.getByText("No playlists match").waitFor();
        await page.getByLabel("Search your playlists").fill("");

        // The phone's back gesture walks the wizard, because the step is the
        // address's query.
        assert.match(page.url(), /step=what/);
        await page.goBack();
        await page.getByRole("heading", { name: "Where are you moving from?" }).waitFor();
        assert.equal(await page.locator("#source-spotify-radio").isChecked(), true);
        await page.getByRole("button", { name: "Continue" }).click();
        await page.getByRole("heading", { name: "What do you want to move?" }).waitFor();

        await page.getByText("Liked songs", { exact: true }).first().waitFor();
        await page.getByText("Some items may not transfer").waitFor();
        await assertNoHorizontalOverflow(page, "transfer what");
      },
    },
    {
      name: "the target step offers every writable service and flags the one without permission",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Continue" }).click();
        await page.getByRole("heading", { name: "Where are you moving to?" }).waitFor();

        await page.getByText("Can create playlists").first().waitFor();
        await page.getByText("Needs permission").waitFor();
        await page.getByText("What we write").waitFor();

        await page.locator("label[for='target-youtube-music-radio']").first().click();
        assert.equal(await page.locator("#target-youtube-music-radio").isChecked(), true);
      },
    },
    {
      name: "the last details carry the prefix preview and the final summary",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Continue" }).click();
        await page.getByRole("heading", { name: "Matching and playlist names" }).waitFor();

        await page.getByRole("switch", { name: /Accept likely matches automatically/ }).waitFor();
        await page.getByLabel("Playlist name prefix").fill("Moved from Spotify —");
        await page.getByText("Moved from Spotify — Late night drive").waitFor();
        await page.getByText("Ready to start").waitFor();
        await assertNoHorizontalOverflow(page, "transfer options");
      },
    },
    {
      name: "starting with two transfers already running lists the two",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Start transfer" }).click();
        await page.getByText("You already have 2 transfers running").waitFor();
        await page
          .getByRole("link", { name: /Spotify → YouTube Music/ })
          .waitFor();
        await page
          .getByRole("link", { name: /Apple Music → Spotify/ })
          .waitFor();

        // The alert sits below the screens, so it has to be brought into view:
        // check it clears the top of the viewport and the sticky footer.
        await page.waitForFunction(
          () => {
            const alert = document.querySelector("[role='alert']");
            const footer = document.querySelector("main > .sticky");

            if (!(alert instanceof HTMLElement)) return false;

            const rect = alert.getBoundingClientRect();
            const limit =
              footer instanceof HTMLElement
                ? footer.getBoundingClientRect().top
                : window.innerHeight;

            return rect.top >= 0 && rect.bottom <= limit;
          },
          undefined,
          { timeout: 5_000 },
        );

        await assertNoHorizontalOverflow(page, "transfer conflict");
      },
    },
    {
      name: "starting lands on the running job with live progress",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Start transfer" }).click();
        await page.waitForURL(`**/library/jobs/${jobId}`, { timeout: 15_000 });
        await page.getByText("Matched 412 of 664 tracks").waitFor();
        await page.getByText("Recent matches").waitFor();
        await page.getByText("Neon Hours").first().waitFor();
        await assertNoHorizontalOverflow(page, "job progress");
      },
    },
    {
      name: "a YouTube quota wait pauses the job with the local resume time",
      run: async (page: any) => {
        const resumesAtMs = Date.now() + 11 * 3_600_000;
        const state = jobs.get(jobId);

        if (state !== undefined) {
          state.snapshot = snapshot({
            status: "waiting_quota",
            phase: "writing",
            progress: { done: 412, total: 664 },
            quotaWait: { resumesAtMs },
          });
        }

        send({ type: "phase", phase: "writing" });
        send({ type: "quota_wait", resumesAtMs });

        await page.getByText("YouTube's daily limit reached.").waitFor();
        await page.getByText(/Continues at/).waitFor();
        await assertNoHorizontalOverflow(page, "job quota wait");
      },
    },
    {
      name: "reloading mid-job restores the snapshot",
      run: async (page: any) => {
        await page.reload();
        await page.getByText(/Placed 412 of 664 tracks/).waitFor();
        await page.getByText("Phases").waitFor();
        await page.getByText("YouTube's daily limit reached.").waitFor();
        await assertNoHorizontalOverflow(page, "job reload");
      },
    },
    {
      name: "the review list shows the uncertain rows with their confidence",
      run: async (page: any) => {
        const state = jobs.get(jobId);

        if (state !== undefined) {
          state.snapshot = snapshot({ status: "needs_review", needsReview: { review: 3, missing: 1 } });
        }

        send({ type: "needs_review", counts: { review: 3, missing: 1 } });

        await page.getByRole("heading", { name: "Review matches" }).waitFor();
        await page.getByText("Night Bus Home (Live)").first().waitFor();
        assert.equal(await page.locator("[data-review-row]").count(), 3);
        await page.getByText("Why this is unsure").waitFor();
        await assertNoHorizontalOverflow(page, "job review");
      },
    },
    {
      name: "accepting, skipping and the bulk actions resolve rows",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Accept", exact: true }).first().click();
        // Four rows need a decision: three uncertain matches and one "not found".
        await page.getByText("3 left to review").waitFor();

        await page.locator("[data-review-row]").first().focus();
        await page.keyboard.press("ArrowDown");
        assert.equal(
          await page.evaluate(() => document.activeElement?.getAttribute("data-review-row") !== null),
          true,
        );
        await page.keyboard.press("s");
        await page.getByText("2 left to review").waitFor();

        await page.getByRole("button", { name: "Accept all suggestions" }).click();
        await page.getByText("1 left to review").waitFor();

        await page.getByRole("tab", { name: /Not found/ }).click();
        await page.getByRole("button", { name: "More options for Blue Hour" }).click();
        await page.getByRole("dialog").waitFor();
        await page.getByRole("heading", { name: "Other options" }).waitFor();
        await page.getByText("Search the catalog").waitFor();
        await page.getByRole("button", { name: "Skip this track" }).waitFor();
        await assertNoHorizontalOverflow(page, "more options");
      },
    },
    {
      name: "a hand-picked catalog match resolves the last row, then the review is sent",
      run: async (page: any) => {
        await page.getByLabel("Search the catalog").fill("blue hour");
        await page.getByLabel("Search the catalog").press("Enter");
        await page.getByRole("button", { name: "Use" }).first().waitFor();
        await page.getByRole("button", { name: "Use" }).first().click();
        await page.getByText("0 left to review").waitFor();

        await page.getByRole("button", { name: "Continue transfer" }).click();
        await page.getByText("Review sent").waitFor();

        send({ type: "phase", phase: "writing" });
        send({ type: "progress", done: 500, total: 664 });
        await page.getByText(/Placed 500 of 664 tracks/).waitFor();
      },
    },
    {
      name: "the results show totals, per-playlist rows and the retry path",
      run: async (page: any) => {
        const state = jobs.get(jobId);

        if (state !== undefined) {
          state.record = record({
            status: "succeeded",
            progress: snapshot({ status: "succeeded", phase: "writing" }),
            result,
            finishedAt: Date.now() - 120_000,
          });
        }

        send({ type: "done", result });

        // The review toast has done its job; dismiss it so the results read
        // without it covering the playlist rows.
        const dismiss = page.getByRole("button", { name: "Dismiss" });

        if ((await dismiss.count()) > 0) await dismiss.first().click();

        await page.getByRole("heading", { name: "Transfer complete" }).waitFor();
        await page.getByText("191").first().waitFor();
        await page.getByText("Late night drive").first().waitFor();
        await page.getByRole("link", { name: "Download report" }).first().waitFor();
        await page.getByRole("link", { name: "Open in YouTube Music" }).first().waitFor();
        await page.getByRole("button", { name: "Retry the 24 failed" }).waitFor();
        // The row is read again on a terminal status, so its finish time and
        // result come from D1 rather than only the socket's last event.
        await page.getByText(/finished 2 minutes ago/).waitFor();
        await assertNoHorizontalOverflow(page, "job results");
      },
    },
    {
      name: "a job that stopped names the cause and keeps what was written",
      run: async (page: any) => {
        await page.goto(`/library/jobs/${failedJobId}`);
        await page.getByRole("heading", { name: "Transfer stopped" }).waitFor();
        await page.getByText(/Spotify stopped answering after 412 tracks/).first().waitFor();
        await page.getByText("Where it stopped").waitFor();
        await page.getByText("Written").first().waitFor();
        await assertNoHorizontalOverflow(page, "job failed");
      },
    },
    {
      name: "a backup file can stand in for a service, with its own counts",
      run: async (page: any) => {
        await page.goto("/library/transfer");
        await page.getByRole("heading", { name: "Where are you moving from?" }).waitFor();
        await page.getByText("A backup file", { exact: true }).click();
        assert.equal(await page.locator("#source-archive-radio").isChecked(), true);

        await page.setInputFiles("input[type=file]", {
          name: "spotistats-spotify-2026-12-01.zip",
          mimeType: "application/zip",
          buffer: Buffer.from("PK\u0003\u0004"),
        });

        await page.getByText(/spotistats-spotify-2026-12-01.zip · 4 playlists, 120 liked songs/).waitFor();
        await page.getByRole("button", { name: "Continue" }).click();
        await page.getByRole("heading", { name: "What do you want to move?" }).waitFor();
        await page.getByText("Everything in this backup").waitFor();
        await page.getByText("From this backup").waitFor();
        await page.getByText(/A restore writes what the file contains/).waitFor();
        await assertNoHorizontalOverflow(page, "backup source");
      },
    },
    {
      name: "a job that finished away from its page toasts and dots the Library tab",
      run: async (page: any) => {
        feed = [
          record({
            id: unseenJobId,
            status: "succeeded",
            resultSeen: false,
            progress: snapshot({ status: "succeeded", phase: "writing" }),
            result,
            finishedAt: Date.now() - 60_000,
          }),
          ...feed,
        ];

        await page.goto("/overview");
        await page.getByText("Your transfer finished").waitFor();
        // The Library tab carries a dot while a result is unseen.
        await page
          .getByRole("link", { name: /Library, 1 finished job to look at/ })
          .first()
          .waitFor();
        await page.getByRole("button", { name: "View" }).first().click();
        await page.waitForURL(`**/library/jobs/${unseenJobId}`, { timeout: 15_000 });
        await page.getByRole("heading", { name: "Transfer complete" }).waitFor();

        // Opening the page marks the result seen, which clears the dot.
        await page.goto("/overview");
        await page.waitForTimeout(400);
        assert.equal(await page.getByText("Your transfer finished").count(), 0);
        await page.getByRole("link", { name: "Library", exact: true }).first().waitFor();
      },
    },
    {
      name: "reduced motion keeps the entrance to a fade",
      run: async (page: any) => {
        const state = jobs.get(jobId);

        if (state !== undefined) {
          state.record = record({ status: "running" });
          state.snapshot = snapshot();
        }

        await page.emulateMedia({ reducedMotion: "reduce" });
        await page.goto(`/library/jobs/${jobId}`);
        await page.getByText("Matched 412 of 664 tracks").waitFor();
        await page.locator("li.enter").first().waitFor();
        // The item fetch replaces the rows once after mount; let it settle so
        // the node measured is the rendered one.
        await page.waitForTimeout(500);

        const motion = await page
          .locator("li.enter")
          .first()
          .evaluate((element: Element) => {
            const style = getComputedStyle(element);

            return {
              duration: style.animationDuration,
              transform: style.transform,
            };
          });

        assert.equal(motion.duration, "0.1s");
        assert.equal(motion.transform, "none");

        await page.emulateMedia({ reducedMotion: "no-preference" });
      },
    },
    {
      name: "200% text zoom still fits on the job and the wizard",
      run: async (page: any) => {
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "job failed at 200%");

        await page.goto("/library/transfer");
        await page.getByRole("heading", { name: "Where are you moving from?" }).waitFor();
        await assertNoHorizontalOverflow(page, "wizard at 200%");

        await setFontScale(page, 100);
      },
    },
    {
      name: "a job that cannot be read shows one card with a retry and a way back",
      note: "The first read is the only thing on screen: no skeleton behind the card and no second, identical error strip.",
      run: async (page: any) => {
        const jobRoute = `**/api/jobs/${jobId}`;

        await page.route(jobRoute, (route: any) =>
          route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ _tag: "InternalServerError" }),
          }),
        );
        // A live socket would still carry a snapshot, so this job is unreadable
        // only when both reads fail: hold the socket open without a frame.
        await page.routeWebSocket(
          /\/api\/jobs\/[^/]+\/live/,
          () => undefined,
        );

        await page.goto(`/library/jobs/${jobId}`);
        await page
          .getByRole("heading", { name: "Couldn't load this transfer" })
          .waitFor({ timeout: 15_000 });
        await page.getByRole("button", { name: "Try again" }).waitFor();
        await page.getByRole("link", { name: "Back to library" }).waitFor();
        // One card, one sentence: the failed-read state must not also render
        // the generic action banner underneath it.
        assert.equal(
          await page.getByText("Spotistats couldn't reach that service right now. Try again in a moment.").count(),
          1,
        );
        assert.equal(await page.locator(".skeleton").count(), 0);
        await assertNoHorizontalOverflow(page, "job load failure");
      },
    },
    {
      name: "retrying an unreadable job brings the transfer back",
      run: async (page: any) => {
        await page.unroute(`**/api/jobs/${jobId}`);
        await page.getByRole("button", { name: "Try again" }).click();
        await page.getByText(/Matched 412 of 664 tracks/).waitFor({ timeout: 15_000 });
        assert.equal(
          await page.getByRole("heading", { name: "Couldn't load this transfer" }).count(),
          0,
        );
      },
    },
    {
      name: "a report past the backups lifecycle says it expired instead of 404ing",
      run: async (page: any) => {
        const state = jobs.get(jobId);

        if (state !== undefined) {
          state.record = record({
            status: "succeeded",
            progress: snapshot({ status: "succeeded", phase: "writing" }),
            result,
            finishedAt: Date.now() - 25 * 3_600_000,
          });
        }

        await page.goto(`/library/jobs/${jobId}`);
        await page.getByRole("heading", { name: "Transfer complete" }).waitFor();
        await page.getByText("Report expired").first().waitFor();
        assert.equal(
          await page.getByRole("link", { name: "Download report" }).count(),
          0,
        );
      },
    },
    {
      name: "a source library that cannot be read blocks the wizard with a retry",
      run: async (page: any) => {
        const sources = "**/api/transfers/sources*";

        await page.route(sources, (route: any) =>
          route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ _tag: "InternalServerError" }),
          }),
        );

        await page.goto("/library/transfer");
        await page.getByRole("heading", { name: "Where are you moving from?" }).waitFor();
        await page.locator("label[for='source-spotify-radio']").first().click();

        await page
          .getByText(/We couldn't read that library/)
          .waitFor({ timeout: 15_000 });
        await page.getByRole("button", { name: "Try again" }).waitFor();

        const continueDisabled = () =>
          page.getByRole("button", { name: "Continue" }).isDisabled();

        assert.equal(await continueDisabled(), true);
        await assertNoHorizontalOverflow(page, "source load failure");
      },
    },
    {
      name: "retrying the source library unlocks Continue",
      run: async (page: any) => {
        const sources = "**/api/transfers/sources*";

        await page.unroute(sources);
        await page.getByRole("button", { name: "Try again" }).click();
        await page.waitForFunction(() => {
          const button = Array.from(document.querySelectorAll("button")).find(
            (element) => element.textContent?.includes("Continue"),
          );

          return button !== undefined && !button.disabled;
        });
        assert.equal(
          await page.getByRole("button", { name: "Continue" }).isDisabled(),
          false,
        );
      },
    },
  ],
};
