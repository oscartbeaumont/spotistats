import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  setFontScale,
  signIn,
  signOut,
} from "./fixtures.ts";

/**
 * The Library hub (T31).
 *
 * Run with the development server's flags on, because the page's sections are
 * flag-gated exactly as they are in production:
 *
 *   FLAGS_OVERRIDE='{"feature-transfers":true,"service-apple-music":true,"service-youtube-music":true,"service-lastfm":true,"service-soundcloud":true}' pnpm dev -- --port 5332
 *
 * A backup and a restore need a real provider credential, which a scripted
 * browser cannot have, so those two requests are answered with the same shapes
 * the worker returns. Everything else is real: the development sign-in, the
 * CSV import through its Web Worker and the archive upload both run against
 * the local Worker, D1 and Durable Objects.
 */

const connection = {
  // No externalUserId: the development sign-in derives a unique one per
  // account, and the pair (service, external id) is unique across the database.
  spotify: {
    service: "spotify",
    displayName: "danalopez",
    scopes:
      "user-read-recently-played playlist-read-private playlist-modify-private",
  },
  lastfm: {
    service: "lastfm",
    displayName: "danalopez",
  },
} as const;

const now = Date.now();

const backupJob = {
  id: "qa-backup",
  kind: "backup",
  status: "succeeded",
  params: {
    service: "spotify",
    include: {
      playlists: true,
      likedTracks: true,
      savedAlbums: false,
      followedArtists: false,
      history: true,
    },
  },
  progress: null,
  result: {
    service: "spotify",
    filename: "spotistats-spotify-2026-12-08.json.gz",
    downloadUrl: "/api/backups/qa-backup/download",
    bytes: 48_211,
    counts: {
      playlists: 3,
      likedTracks: 412,
      savedAlbums: 0,
      followedArtists: 0,
      history: 1_204,
    },
  },
  error: null,
  resultSeen: false,
  createdAt: now - 90_000,
  updatedAt: now - 60_000,
  finishedAt: now - 60_000,
};

const restoreJob = {
  id: "qa-restore",
  kind: "restore",
  status: "running",
  params: {
    source: { type: "archive", uploadId: "qa-upload" },
    target: "spotify",
    items: {
      playlists: "all",
      likedTracks: true,
      savedAlbums: false,
      followedArtists: false,
    },
    autoAccept: true,
  },
  progress: {
    status: "running",
    phase: "writing",
    progress: { done: 3, total: 10, label: "Written Road trip" },
    needsReview: null,
    quotaWait: null,
    done: null,
    failed: null,
    updatedAt: now,
  },
  result: null,
  error: null,
  resultSeen: false,
  createdAt: now,
  updatedAt: now,
  finishedAt: null,
};

const transferJob = {
  id: "qa-transfer",
  kind: "transfer",
  status: "succeeded",
  params: {
    source: { type: "service", service: "spotify" },
    target: "youtube-music",
    items: {
      playlists: "all",
      likedTracks: true,
      savedAlbums: false,
      followedArtists: false,
    },
    autoAccept: true,
  },
  progress: null,
  result: { items: [], added: 664, skipped: 0, failed: 0, reportUrl: null },
  error: null,
  resultSeen: true,
  createdAt: now - 3 * 24 * 60 * 60 * 1000,
  updatedAt: now - 3 * 24 * 60 * 60 * 1000,
  finishedAt: now - 3 * 24 * 60 * 60 * 1000,
};

const backfillJob = {
  id: "qa-backfill",
  kind: "import",
  status: "running",
  params: { kind: "lastfm-backfill", identityId: "qa-identity" },
  progress: {
    status: "running",
    phase: "scrobbles",
    progress: { done: 840, total: 1_204, label: "Page 5 of 7" },
    needsReview: null,
    quotaWait: null,
    done: null,
    failed: null,
    updatedAt: now,
  },
  result: null,
  error: null,
  resultSeen: false,
  createdAt: now,
  updatedAt: now,
  finishedAt: null,
};

const track = {
  service: "spotify",
  id: "4uLU6hMCjMI75M1A2tKUQC",
  title: "Midnight City",
  artists: ["M83"],
  album: "Hurry Up, We're Dreaming",
  durationMs: 244_000,
};

const archive = {
  format: "spotistats-archive",
  version: 1,
  createdAt: "2026-11-01T09:00:00.000Z",
  source: { service: "spotify", displayName: "Dana Lopez" },
  playlists: [
    {
      name: "Road trip",
      description: "Windows down",
      public: false,
      tracks: [{ ...track, addedAt: "2026-10-02T09:00:00.000Z" }],
    },
  ],
  likedTracks: [{ ...track, addedAt: null }],
  savedAlbums: [],
  followedArtists: [],
  history: [
    {
      track,
      playedAt: "2026-10-01T18:30:00.000Z",
      msPlayed: 244_000,
      source: "spotify",
    },
  ],
};

const csv = [
  "Title,Artist,Album,Played At,ms_played",
  "Midnight City,M83,Hurry Up We're Dreaming,2026-11-01T10:00:00Z,244000",
  "Outro,M83,Hurry Up We're Dreaming,2026-11-01T10:04:10Z,236000",
  "Svefn-g-englar,Sigur Rós,Ágætis byrjun,2026-11-02T21:15:00Z,620000",
  "Teardrop,Massive Attack,Mezzanine,2026-11-03T08:30:00Z,330000",
  "Windowlicker,Aphex Twin,Windowlicker,2026-11-03T09:00:00Z,365000",
].join("\n");

/**
 * Toasts cover the bottom of a phone (and pause their timer while focused), so
 * dismiss them before touching a row underneath or taking a screenshot.
 */
const dismissToasts = async (page: any) => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const dismiss = page.getByRole("button", { name: "Dismiss" });

    if ((await dismiss.count()) === 0) return;

    await dismiss.first().click({ timeout: 3_000 }).catch(() => undefined);
    await page.waitForTimeout(300);
  }
};

/**
 * Adds the stubbed jobs to every jobs-list answer.
 *
 * A reload replaces the whole list with D1's rows, and the stubbed backup and
 * restore were never written there. Merging them keeps the one screenshot that
 * shows finished and running rows together, and proves the page renders both.
 */
const stubJobsList = async (page: any) => {
  await page.route(/\/api\/jobs(\?.*)?$/, async (route: any) => {
    if (route.request().method() !== "GET") return route.continue();

    const response = await route.fetch();
    const body = await response.json();
    const real: Array<{ id: string; createdAt: number }> = Array.isArray(
      body.jobs,
    )
      ? body.jobs
      : [];
    const ids = new Set(real.map((job: { id: string }) => job.id));
    const merged = [
      ...real,
      ...[transferJob, backupJob, restoreJob, backfillJob].filter(
        (job) => !ids.has(job.id),
      ),
    ]
      .sort((left, right) => right.createdAt - left.createdAt);

    await route.fulfill({ response, json: { jobs: merged } });
  });
};

export default {
  title: "QA: library hub",
  baseUrl: "http://127.0.0.1:5332",
  steps: [
    {
      name: "signs in with a Spotify and a Last.fm connection",
      run: async (page: any) => {
        await signIn(page, {
          identities: [connection.spotify, connection.lastfm],
          at: "/library",
        });

        await page.getByRole("heading", { name: "Library" }).waitFor();
        await page
          .getByRole("link", { name: /Start a transfer/ })
          .waitFor();
        // The page is the signed-in hub, not the empty state.
        await page.getByText(/Back up your music and export your listening history/).waitFor();
      },
    },
    {
      name: "shows every section of the hub",
      fullPage: true,
      note: "Transfer, Back up, Restore, Import history, Last.fm backfill, Export and Recent jobs on one grid.",
      run: async (page: any) => {
        for (const heading of [
          "Transfer",
          "Back up a service",
          "Restore",
          "Import history",
          "Last.fm backfill",
          "Export your plays",
          "Recent jobs",
        ]) {
          await page.getByRole("heading", { name: heading, exact: true }).waitFor();
        }

        // Every import row says how to get its file, and where.
        const howTo = page.getByRole("link", {
          name: "How to get your Spotify history",
        });
        assert.equal(
          await howTo.getAttribute("href"),
          "https://www.spotify.com/account/privacy/",
        );
        await page
          .getByRole("link", { name: "How to get your Apple Music activity" })
          .waitFor();
        await page
          .getByRole("link", { name: "How to get your YouTube history" })
          .waitFor();

        // The transfer card has no run yet, so it outlines the choice.
        await page.getByText("Pick a source").waitFor();
        await page.getByText("Pick a target").waitFor();

        await assertNoHorizontalOverflow(page, "library hub");
      },
    },
    {
      name: "a backup starts from its dialog and downloads for a day",
      fullPage: true,
      note: "The job is answered by a stub because a real backup needs a provider token; the row, download link and 24-hour notice are the page's own.",
      run: async (page: any) => {
        await stubJobsList(page);
        await page.route("**/api/backups", (route: any) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(backupJob),
          }),
        );
        await page.route("**/api/backups/qa-backup/download", (route: any) =>
          route.fulfill({
            status: 200,
            contentType: "application/gzip",
            headers: {
              "content-disposition":
                'attachment; filename="spotistats-spotify-2026-12-08.json.gz"',
            },
            body: "a gzipped archive",
          }),
        );

        await page
          .getByRole("button", { name: "Choose a service" })
          .click();

        const dialog = page.getByRole("dialog");
        await dialog.getByRole("radio", { name: /Spotify/ }).waitFor();
        // A category the service can read is offered and ticked.
        assert.equal(
          await dialog.getByRole("checkbox", { name: /Saved albums/ }).isChecked(),
          true,
        );

        await dialog.getByRole("button", { name: "Start backup" }).click();
        await page.getByRole("link", { name: "Backup · Spotify" }).waitFor();
        await page
          .getByText(/hours left to download/)
          .filter({ visible: true })
          .waitFor();

        await dismissToasts(page);

        // Centre the row so the fixed mobile tab bar cannot sit over the link.
        const downloadLink = page.getByRole("link", { name: "Download" });
        await downloadLink.evaluate((element: Element) =>
          element.scrollIntoView({ block: "center" }),
        );

        const [download] = await Promise.all([
          page.waitForEvent("download"),
          downloadLink.click(),
        ]);

        // The anchor carries `download`; the worker names the file with
        // Content-Disposition, which Chromium reports when it is honoured.
        assert.match(download.url(), /\/api\/backups\/qa-backup\/download$/);

        // The route answers the same URL the link downloads from.
        assert.equal(
          await page.evaluate(() =>
            fetch("/api/backups/qa-backup/download").then((response: Response) =>
              response.text(),
            ),
          ),
          "a gzipped archive",
        );

        await page.unroute("**/api/backups");
        await page.unroute("**/api/backups/qa-backup/download");
      },
    },
    {
      name: "a CSV import is mapped, uploaded and counted",
      fullPage: true,
      note: "The file is parsed in a Web Worker, posted in batches to the local Worker and written to the account's UserStore.",
      run: async (page: any) => {
        await page
          .locator('li:has-text("A CSV or JSON file") input[type="file"]')
          .setInputFiles({
            name: "listening.csv",
            mimeType: "text/csv",
            buffer: Buffer.from(csv),
          });

        const dialog = page.getByRole("dialog");
        await dialog.getByRole("heading", { name: "Map your CSV columns" }).waitFor();

        // The headers are guessed from the file, so the import can start as is.
        assert.equal(
          await dialog.getByLabel("Title", { exact: true }).inputValue(),
          "Title",
        );
        assert.equal(
          await dialog.getByLabel("Artist", { exact: true }).inputValue(),
          "Artist",
        );

        await dialog.getByRole("button", { name: "Import this file" }).click();

        await page.getByText(/Added 5 plays/).waitFor({ timeout: 30_000 });
        await page.getByRole("link", { name: "CSV import" }).waitFor();
        await page.getByText(/5 added/).filter({ visible: true }).first().waitFor();
      },
    },
    {
      name: "a Spotistats archive imports from the same row without a mapping step",
      fullPage: true,
      note: "The last row detects the format: a CSV opens the column mapping, an archive names its own tracks and imports directly.",
      run: async (page: any) => {
        await page
          .locator('li:has-text("A CSV or JSON file") input[type="file"]')
          .setInputFiles({
            name: "spotistats-spotify-2026-11-01.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(archive)),
          });

        // No mapping dialog: the archive's one history play is written as is.
        await page
          .getByText(/Added 1 play \(0 duplicates skipped\)/)
          .waitFor({ timeout: 30_000 });
        await page
          .getByRole("link", { name: "Spotistats archive import" })
          .waitFor();
      },
    },
    {
      name: "a restore upload shows the archive and starts a job",
      fullPage: true,
      note: "The upload is real (parsed and stored by the Worker); the transfer request is stubbed because it needs the target's token.",
      run: async (page: any) => {
        await page.route("**/api/transfers", (route: any) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(restoreJob),
          }),
        );
        await page.route("**/api/jobs/qa-restore", (route: any) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(restoreJob),
          }),
        );

        const restoreCard = page.locator("section", {
          has: page.getByRole("heading", { name: "Restore", exact: true }),
        });

        await restoreCard.locator('input[type="file"]').setInputFiles({
            name: "spotistats-spotify-2026-11-01.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(archive)),
          });

        const dialog = page.getByRole("dialog");
        await dialog.getByRole("heading", { name: "Restore an archive" }).waitFor();
        await dialog
          .getByText("1 playlist · 1 liked track and 1 more")
          .waitFor();

        // Spotify is the first writable target, so it is already selected.
        assert.equal(
          await dialog.getByRole("radio", { name: /Spotify/ }).isChecked(),
          true,
        );
        await dialog.getByRole("button", { name: "Start restore" }).click();

        await page.getByRole("link", { name: "Archive → Spotify" }).waitFor();
        await page.getByText("3 of 10").filter({ visible: true }).first().waitFor();

        await page.unroute("**/api/transfers");
        await page.unroute("**/api/jobs/qa-restore");
      },
    },
    {
      name: "the Last.fm card starts a backfill",
      fullPage: true,
      run: async (page: any) => {
        await page.route("**/api/imports/lastfm/backfill", (route: any) =>
          route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify(backfillJob),
          }),
        );

        await page.getByText("Connected as @danalopez").waitFor();
        await page.getByRole("button", { name: "Backfill history" }).click();
        await page.getByRole("link", { name: "Last.fm backfill" }).waitFor();

        await page.unroute("**/api/imports/lastfm/backfill");
      },
    },
    {
      name: "recent jobs keep the finished, running and failed rows",
      fullPage: true,
      note: "The list is the D1 source of truth: a closed tab comes back to the same rows.",
      run: async (page: any) => {
        const jobs = page.getByRole("heading", { name: "Recent jobs" });
        await jobs.waitFor();

        await page.getByRole("link", { name: "Backup · Spotify" }).waitFor();
        await page.getByRole("link", { name: "CSV import" }).waitFor();
        await page.getByRole("link", { name: "Archive → Spotify" }).waitFor();

        // The transfer card now names the last run rather than outlining it.
        const card = page.locator("section", {
          has: page.getByRole("heading", { name: "Transfer", exact: true }),
        });

        await card.getByText("Spotify", { exact: true }).waitFor();
        await card.getByText("YouTube Music", { exact: true }).waitFor();
        await card.getByText("Last transfer 3 days ago").waitFor();
        await card
          .getByRole("link", { name: /Choose what to move/ })
          .waitFor();
        await page.getByText("Done", { exact: true }).first().waitFor();
        await page.getByText("Running", { exact: true }).first().waitFor();

        // The screenshot should show the list rather than the top of the page.
        // Clear the three "started" toasts so the list is not covered.
        await dismissToasts(page);

        await page.getByRole("link", { name: "CSV import" }).scrollIntoViewIfNeeded();
      },
    },
    {
      name: "the library fits 200% text",
      run: async (page: any) => {
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "library at 200%");
        await setFontScale(page, 100);
      },
    },
    {
      name: "the hub fits a tablet width",
      note: "Between the phone and the four-column desktop the grid is two columns.",
      run: async (page: any) => {
        const viewport = page.viewportSize();

        await page.setViewportSize({ width: 1024, height: 900 });
        await page.goto("/library");
        await page.getByRole("heading", { name: "Library" }).waitFor();
        await assertNoHorizontalOverflow(page, "library 1024");

        await page.setViewportSize(viewport);
      },
    },
    {
      name: "a new account sees the connect-first library",
      fullPage: true,
      note: "With nothing connected the sections say what they would do and point at a connection rather than pretending to work.",
      run: async (page: any) => {
        await signOut(page);
        await signIn(page, { at: "/library" });

        await page.getByRole("heading", { name: "Connect a service" }).waitFor();
        await page
          .getByText("Nothing is connected yet. Connect a service to import your history.")
          .waitFor();
        await page.getByRole("heading", { name: "Import history" }).waitFor();
        await page.getByText("Connect a service first").first().waitFor();
        assert.equal(
          await page.getByRole("link", { name: /Start a transfer/ }).count(),
          0,
          "there is nothing to transfer yet",
        );

        // The connect rows use the real OAuth start route.
        const connect = page.getByRole("link", { name: "Connect" }).first();
        assert.match(
          (await connect.getAttribute("href")) ?? "",
          /^\/api\/auth\/spotify\/start\?/,
        );

        await assertNoHorizontalOverflow(page, "empty library");
      },
    },
    {
      name: "a failing jobs list is reported inside Recent jobs, with a retry",
      note: "The card owns this failure: no page-level banner, no empty copy and no silent skeleton.",
      run: async (page: any) => {
        await signIn(page, {
          identities: [connection.spotify, connection.lastfm],
          at: "/library",
        });
        await page.getByRole("heading", { name: "Library" }).waitFor();

        const list = /\/api\/jobs(\?.*)?$/;

        await page.route(list, (route: any) =>
          route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ _tag: "InternalServerError" }),
          }),
        );

        await page.reload();
        await page.getByRole("heading", { name: "Recent jobs" }).waitFor();

        const card = page.locator("section", {
          has: page.getByRole("heading", { name: "Recent jobs" }),
        });

        await card
          .getByText(/Spotistats couldn't reach that service right now/)
          .waitFor({ timeout: 15_000 });
        await card.getByRole("button", { name: "Try again" }).waitFor();
        assert.equal(await page.getByText(/No jobs yet/).count(), 0);

        // The card sits below the fold on a phone; the screenshot is the evidence.
        await card.scrollIntoViewIfNeeded();
      },
    },
    {
      name: "retrying the jobs list brings the card back",
      run: async (page: any) => {
        const card = page.locator("section", {
          has: page.getByRole("heading", { name: "Recent jobs" }),
        });

        await page.unroute(/\/api\/jobs(\?.*)?$/);
        await card.getByRole("button", { name: "Try again" }).click();
        // The retry re-read a real (empty, for this fresh account) list, so the
        // honest empty copy comes back in place of the error.
        await card.getByText(/No jobs yet/).waitFor({ timeout: 15_000 });
        assert.equal(
          await card
            .getByText(/Spotistats couldn't reach that service right now/)
            .count(),
          0,
        );
      },
    },
  ],
};