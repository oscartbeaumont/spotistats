import assert from "node:assert/strict";

import type { WebSocketRoute } from "playwright-core";

/**
 * Fictional fixtures and helpers shared by the QA scenarios.
 *
 * Signing in goes through the Worker's development-only `POST /__dev/session`,
 * which creates a throwaway account and sets the real session cookie. The
 * server can therefore render the signed-in shell on the very first request,
 * exactly as it does for a real session, and nothing here touches Spotify or a
 * real account.
 *
 * The API stubs below mirror `src/api` closely enough for the pages to run
 * their real code: `/api/config` carries the documented flags and
 * capabilities, `/api/stats/*` serves the numbers a scenario wants to see, and
 * `/api/jobs` plus the JobHub socket let a job move from queued to done
 * without a Workflow.
 */

export const demoDisplayName = "Dana Lopez";

/* ------------------------------------------------------------------ session */

export type ServiceId =
  | "spotify"
  | "apple-music"
  | "youtube-music"
  | "lastfm"
  | "soundcloud";

export type FeatureKey =
  | "feature-transfers"
  | "feature-public-profiles"
  | "feature-file-imports";

/**
 * A connection a QA account holds.
 *
 * The development sign-in links these without a credential, so a page that
 * needs a connected service can be reviewed until a real provider handshake
 * is available. Omit `externalUserId`: the sign-in derives one per account,
 * and (service, external id) is unique across the whole database, so a
 * repeated id links nothing.
 */
export interface DemoIdentity {
  readonly service: ServiceId;
  readonly displayName?: string;
  readonly externalUserId?: string;
  readonly scopes?: string;
}

export interface SignInOptions {
  readonly displayName?: string;
  /** Navigate here after signing in; defaults to the overview. */
  readonly at?: string;
  /** Services to link to the throwaway account, e.g. `["spotify"]`. */
  readonly services?: readonly string[];
  /**
   * Attach one tokenless identity with history on, so a page that branches on
   * the connection sees the connected case. Development-only.
   */
  readonly linkedService?: string;
  /** Connections with their own display name or scopes. */
  readonly identities?: readonly DemoIdentity[];
  /**
   * Makes the account a public profile with this name and seeds a month of
   * plays (T34). The server may suffix a name another run already took, so
   * the resolved name is returned.
   */
  readonly publicProfile?: string;
  /**
   * `false` claims the public name but leaves the profile private, so a
   * scenario can compare that response with an unknown name. Defaults to
   * public.
   */
  readonly profilePublic?: boolean;
}

/**
 * Creates a QA account and adopts its session cookie. Returns the public
 * profile's resolved username when one was asked for.
 */
export async function signIn(
  page: any,
  options: SignInOptions = {},
): Promise<string | null> {
  const displayName = options.displayName ?? demoDisplayName;
  const identities = options.identities ?? [];

  await page.goto("/");
  const username = await page.evaluate(
    async ({
      displayName: name,
      identities: connections,
      services,
      linkedService,
      publicProfile,
      profilePublic,
    }: {
      displayName: string;
      identities: readonly DemoIdentity[];
      services: readonly string[];
      linkedService?: string;
      publicProfile?: string;
      profilePublic?: boolean;
    }) => {
      const response = await fetch("/__dev/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          displayName: name,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          ...(services.length === 0 ? {} : { services }),
          ...(linkedService === undefined ? {} : { linkService: linkedService }),
          ...(connections.length === 0 ? {} : { identities: connections }),
          ...(publicProfile === undefined
            ? {}
            : { publicProfile, profilePublic: profilePublic ?? true }),
        }),
      });

      if (!response.ok) {
        throw new Error(`Development sign-in failed: ${response.status}`);
      }

      const body = (await response.json()) as {
        profile?: { username?: string } | null;
      };

      return body.profile?.username ?? null;
    },
    {
      displayName,
      identities,
      services: options.services ?? [],
      linkedService: options.linkedService,
      publicProfile: options.publicProfile,
      profilePublic: options.profilePublic,
    },
  );

  await page.goto(options.at ?? "/overview");

  return username;
}

/** Drops the session cookie without changing the account. */
export async function signOut(page: any) {
  await page.context().clearCookies();
}

/* ------------------------------------------------------------------- config */

export type TopLists = "none" | "partial" | "full";
export type WriteBatch = "none" | "single" | "batch" | "whole-list";

/** `Capabilities` from `src/api`, as the pages receive it. */
export interface Capabilities {
  readonly signIn: boolean;
  readonly history: {
    readonly api: "none" | "exact" | "approx";
    readonly backfill: boolean;
    readonly fileImport: boolean;
  };
  readonly nowPlaying: boolean;
  readonly topLists: TopLists;
  readonly library: {
    readonly playlists: "none" | "read" | "readwrite";
    readonly likedTracks: "none" | "read" | "readwrite";
    readonly savedAlbums: "none" | "read" | "readwrite";
    readonly followedArtists: "none" | "read" | "readwrite";
  };
  readonly catalog: { readonly isrc: boolean; readonly search: boolean };
  readonly writeBatch: WriteBatch;
}

export interface Config {
  readonly services: Record<
    ServiceId,
    { readonly enabled: boolean; readonly capabilities: Capabilities }
  >;
  readonly features: Record<FeatureKey, boolean>;
}

export const serviceIds: readonly ServiceId[] = [
  "spotify",
  "apple-music",
  "youtube-music",
  "lastfm",
  "soundcloud",
];

export const featureKeys: readonly FeatureKey[] = [
  "feature-transfers",
  "feature-public-profiles",
  "feature-file-imports",
];

/** A service that reads and writes everything, like Spotify. */
export const fullCapabilities: Capabilities = {
  signIn: true,
  history: { api: "exact", backfill: false, fileImport: true },
  nowPlaying: true,
  topLists: "full",
  library: {
    playlists: "readwrite",
    likedTracks: "readwrite",
    savedAlbums: "readwrite",
    followedArtists: "readwrite",
  },
  catalog: { isrc: true, search: true },
  writeBatch: "batch",
};

/** A history-only service, like Last.fm. */
export const historyCapabilities: Capabilities = {
  ...fullCapabilities,
  nowPlaying: true,
  library: {
    playlists: "none",
    likedTracks: "readwrite",
    savedAlbums: "none",
    followedArtists: "none",
  },
  catalog: { isrc: false, search: false },
  writeBatch: "single",
};

/** A library-only service, like YouTube Music. */
export const writeOnlyCapabilities: Capabilities = {
  ...fullCapabilities,
  history: { api: "none", backfill: false, fileImport: true },
  nowPlaying: false,
  topLists: "none",
};

export interface ConfigOptions {
  readonly services?: Partial<
    Record<ServiceId, { readonly enabled: boolean; readonly capabilities?: Capabilities }>
  >;
  readonly features?: Partial<Record<FeatureKey, boolean>>;
}

/**
 * The `/api/config` body.
 *
 * Defaults match ARCHITECTURE §9: Spotify on, the other four waiting for their
 * upstream issue, file imports on and the other features off. A scenario names
 * only what it changes, so a flag's production default stays the fixture's
 * default.
 */
export function configFixture(options: ConfigOptions = {}): Config {
  const services = Object.fromEntries(
    serviceIds.map((id) => {
      const given = options.services?.[id];

      return [
        id,
        {
          enabled: given?.enabled ?? id === "spotify",
          capabilities: given?.capabilities ?? fullCapabilities,
        },
      ];
    }),
  ) as Config["services"];

  const features = Object.fromEntries(
    featureKeys.map((key) => [
      key,
      options.features?.[key] ?? key === "feature-file-imports",
    ]),
  ) as Config["features"];

  return { services, features };
}

/** Stubs `GET /api/config`; omit the options for the documented defaults. */
export async function installConfig(page: any, options: ConfigOptions = {}) {
  // A path regex, not a glob: `**/api/config` would also catch the client's
  // `/src/api/...` module requests in a dev run.
  await page.route(/\/api\/config$/, (route: any) =>
    route.fulfill(json(configFixture(options))),
  );
}

/* --------------------------------------------------------------------- API */

/** A Playwright `fulfill` options object for a JSON body. */
export function json(body: unknown, status = 200) {
  return {
    status,
    contentType: "application/json",
    body: JSON.stringify(body),
  };
}

/** A painted cover image, so a list has artwork without network access. */
export function coverImage(colour: string, label: string, size = 120): string {
  return `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="10" fill="${colour}"/><text x="12" y="${size - 16}" font-family="monospace" font-size="16" fill="#121212">${label}</text></svg>`,
  )}`;
}

/** Stubs `GET /api/now-playing`; `null` is the quiet state. */
export async function installNowPlaying(page: any, info: unknown | null) {
  await page.route(/\/api\/now-playing$/, (route: any) =>
    route.fulfill(json(info)),
  );
}

export interface StatsStubs {
  /** `GET /api/stats/insights` — the range arrives on the URL. */
  readonly insights?: unknown | ((url: URL) => unknown);
  /** `GET /api/stats/weeks`. */
  readonly weeks?: unknown | ((url: URL) => unknown);
  /** `GET /api/stats/weeks/:weekStart`. */
  readonly week?: unknown | ((url: URL, weekStart: string) => unknown);
  /** `GET /api/stats/top/:kind`. */
  readonly top?: unknown | ((url: URL, kind: string) => unknown);
  /** `GET /api/stats/recent`. */
  readonly recent?: unknown | ((url: URL) => unknown);
  /** Added before every answer, to screenshot a loading state. */
  readonly delayMs?: number;
}

/**
 * Serves the stats reads a page makes. A path without a stub falls through to
 * the Worker, so a scenario can stub only the range it asserts on.
 */
export async function installStats(page: any, stubs: StatsStubs) {
  const resolve = (value: unknown, ...args: [URL, string]) =>
    typeof value === "function"
      ? (value as (...rest: [URL, string]) => unknown)(...args)
      : value;

  await page.route(/\/api\/stats\//, async (route: any) => {
    const url = new URL(route.request().url());
    const path = url.pathname;

    if (stubs.delayMs !== undefined) {
      await new Promise((done) => setTimeout(done, stubs.delayMs));
    }

    if (path === "/api/stats/insights" && stubs.insights !== undefined) {
      return route.fulfill(json(resolve(stubs.insights, url, "")));
    }

    if (path === "/api/stats/weeks" && stubs.weeks !== undefined) {
      return route.fulfill(json(resolve(stubs.weeks, url, "")));
    }

    const week = /^\/api\/stats\/weeks\/(\d{4}-\d{2}-\d{2})$/.exec(path);

    if (week?.[1] !== undefined && stubs.week !== undefined) {
      return route.fulfill(json(resolve(stubs.week, url, week[1])));
    }

    const top = /^\/api\/stats\/top\/([^/]+)$/.exec(path);

    if (top?.[1] !== undefined && stubs.top !== undefined) {
      return route.fulfill(json(resolve(stubs.top, url, top[1])));
    }

    if (path === "/api/stats/recent" && stubs.recent !== undefined) {
      return route.fulfill(json(resolve(stubs.recent, url, "")));
    }

    return route.continue();
  });
}

/* -------------------------------------------------------------------- jobs */

export type JobStatus =
  | "queued"
  | "running"
  | "needs_review"
  | "writing"
  | "waiting_quota"
  | "succeeded"
  | "failed"
  | "cancelled";

export type JobKind =
  | "import"
  | "transfer"
  | "backup"
  | "restore"
  | "merge"
  | "migrate";

/** `JobSnapshot` from `src/api/jobs.ts`, which the JobHub sends on connect. */
export interface JobSnapshot {
  readonly status: JobStatus;
  readonly phase: string | null;
  readonly progress: { readonly done: number; readonly total: number; readonly label?: string } | null;
  readonly needsReview: { readonly review: number; readonly missing: number } | null;
  readonly quotaWait: { readonly resumesAtMs: number } | null;
  readonly done: { readonly result: unknown } | null;
  readonly failed: { readonly error: string; readonly reason: "cancelled" | null } | null;
  readonly updatedAt: number;
}

/** `JobRecord` from `src/api/jobs.ts`. */
export interface JobRecord {
  readonly id: string;
  readonly kind: JobKind;
  readonly status: JobStatus;
  readonly params: unknown;
  readonly progress: JobSnapshot | null;
  readonly result: unknown;
  readonly error: string | null;
  readonly resultSeen: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly finishedAt: number | null;
}

/** A job in the state most tests start from: running, with no progress yet. */
export function jobRecord(overrides: Partial<JobRecord> = {}): JobRecord {
  const now = Date.now();

  return {
    id: "01JOB",
    kind: "transfer",
    status: "running",
    params: {},
    progress: null,
    result: null,
    error: null,
    resultSeen: false,
    createdAt: now - 60_000,
    updatedAt: now - 30_000,
    finishedAt: null,
    ...overrides,
  };
}

/** A progress snapshot at a given phase. */
export function jobSnapshot(overrides: Partial<JobSnapshot> = {}): JobSnapshot {
  return {
    status: "running",
    phase: null,
    progress: null,
    needsReview: null,
    quotaWait: null,
    done: null,
    failed: null,
    updatedAt: Date.now(),
    ...overrides,
  };
}

export interface JobsStubOptions {
  /** Every job the list and detail routes serve. */
  readonly jobs: readonly JobRecord[];
  /** One page of transfer rows; the default is an empty last page. */
  readonly items?: (jobId: string, url: URL) => unknown;
  /** `POST /api/jobs/:id/review`; the default moves to running. */
  readonly review?: (jobId: string) => unknown;
  /** `POST /api/jobs/:id/cancel`; the default cancels. */
  readonly cancel?: (jobId: string) => unknown;
  /**
   * The snapshot the JobHub sends when the page opens its socket. Defaults to
   * the record's `progress`, so a reload mid-job shows the stored state.
   */
  readonly snapshot?: (jobId: string) => JobSnapshot | null;
  /** `false` leaves the socket un-stubbed so polling handles the job. */
  readonly live?: boolean;
}

export interface JobsStub {
  /** Sends a message down the open JobHub socket, if one is connected. */
  send(message: unknown): void;
  /** Replaces a job's record, for a later request or a socket snapshot. */
  update(job: JobRecord): void;
  /** The jobs the routes serve, newest first. */
  records(): readonly JobRecord[];
}

/**
 * Serves the jobs API and stands in for the JobHub socket.
 *
 * A scenario advances a job by calling `update` and then `send` with the event
 * the workflow would publish. Without `live`, the client's polling fallback
 * reads the same records, so both transports are covered by one fixture.
 */
export async function installJobs(
  page: any,
  options: JobsStubOptions,
): Promise<JobsStub> {
  const records = new Map<string, JobRecord>(
    options.jobs.map((job) => [job.id, job]),
  );
  let hub: WebSocketRoute | null = null;

  await page.route(/\/api\/jobs(?:\/|\?|$)/, async (route: any) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;

    if (request.method() !== "GET") {
      const match = /^\/api\/jobs\/([^/]+)\/(review|cancel|seen)$/.exec(path);
      const id = match?.[1] ?? "";
      const action = match?.[2];
      const current = records.get(id);

      if (action === "review") {
        const answer = options.review?.(id) ?? {
          ...(current ?? jobRecord({ id })),
          status: "running",
        };

        if (typeof answer === "object" && answer !== null) {
          records.set(id, answer as JobRecord);
        }

        return route.fulfill(json(answer));
      }

      if (action === "cancel") {
        const answer = options.cancel?.(id) ?? {
          ...(current ?? jobRecord({ id })),
          status: "cancelled",
          finishedAt: Date.now(),
        };

        if (typeof answer === "object" && answer !== null) {
          records.set(id, answer as JobRecord);
        }

        return route.fulfill(json(answer));
      }

      if (action === "seen" && current !== undefined) {
        const next = { ...current, resultSeen: true };

        records.set(id, next);

        return route.fulfill(json(next));
      }

      return route.fulfill(json({ _tag: "NotFound" }, 404));
    }

    if (path === "/api/jobs" || path === "/api/jobs/") {
      const sorted = [...records.values()].sort(
        (left, right) => right.createdAt - left.createdAt,
      );

      return route.fulfill(json({ jobs: sorted }));
    }

    const items = /^\/api\/jobs\/([^/]+)\/items$/.exec(path);

    if (items?.[1] !== undefined) {
      return route.fulfill(
        json(options.items?.(items[1], url) ?? { items: [], nextCursor: null }),
      );
    }

    const report = /^\/api\/jobs\/([^/]+)\/report$/.exec(path);

    if (report !== null) {
      return route.fulfill({
        status: 200,
        contentType: "text/csv",
        body: "playlist,track,status\n",
      });
    }

    const job = /^\/api\/jobs\/([^/]+)$/.exec(path);
    const found = job?.[1] === undefined ? undefined : records.get(job[1]);

    return found === undefined
      ? route.fulfill(json({ _tag: "NotFound" }, 404))
      : route.fulfill(json(found));
  });

  if (options.live !== false) {
    await page.routeWebSocket(/\/api\/jobs\/[^/]+\/live/, (ws: WebSocketRoute) => {
      hub = ws;

      const id =
        new URL(ws.url(), "http://localhost").pathname.split("/")[3] ?? "";
      const record = records.get(id);
      const snapshot =
        options.snapshot?.(id) ?? record?.progress ?? jobSnapshot({ status: record?.status ?? "running" });

      ws.send(JSON.stringify({ type: "snapshot", snapshot }));
    });
  }

  return {
    send: (message: unknown) => hub?.send(JSON.stringify(message)),
    update: (job: JobRecord) => {
      records.set(job.id, job);
    },
    records: () => [...records.values()],
  };
}

/* ------------------------------------------------------------------ layout */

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

/** The page's active navigation label, or null when neither bar is visible. */
export async function activeTab(page: any): Promise<string | null> {
  return page.evaluate(() => {
    const current = document.querySelector('[aria-current="page"]');
    const link = current?.closest("a");

    return link instanceof HTMLAnchorElement ? (link.textContent ?? "").trim() : null;
  });
}
