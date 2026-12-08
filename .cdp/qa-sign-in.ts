import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  setFontScale,
  signIn,
} from "./fixtures.ts";

/**
 * QA: sign-in, its error states, and the merge confirmation (T28).
 *
 * OAuth and the merge preview are stubbed at the network boundary: a scripted
 * browser cannot complete a provider's consent screen, and the fixture accounts
 * below stand in for the two the server would find. Everything else is the real
 * Worker and the real SSR pages.
 */

const capabilities = {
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
} as const;

const config = {
  services: {
    spotify: { enabled: true, capabilities },
    "apple-music": { enabled: true, capabilities },
    "youtube-music": { enabled: true, capabilities },
    lastfm: { enabled: true, capabilities },
    soundcloud: { enabled: false, capabilities },
  },
  features: {
    "feature-transfers": true,
    "feature-public-profiles": true,
    "feature-file-imports": true,
  },
} as const;

const now = Date.UTC(2026, 11, 8, 12);

const preview = {
  survivor: {
    id: "account-survivor",
    displayName: "Dana Lopez",
    avatarUrl: null,
    username: "danalopez",
    createdAt: Date.UTC(2024, 2, 14, 12),
    plays: 12_408,
    tracks: 900,
    services: ["spotify", "lastfm"],
  },
  merged: {
    id: "account-merged",
    displayName: "dana.l",
    avatarUrl: null,
    username: "dana-l",
    createdAt: now,
    plays: 3_160,
    tracks: 400,
    services: ["apple-music"],
  },
} as const;

const job = {
  id: "01JOBMERGE",
  kind: "merge",
  status: "queued",
  params: { survivorAccountId: "account-survivor", mergedAccountId: "account-merged" },
  progress: null,
  result: null,
  error: null,
  resultSeen: false,
  createdAt: now,
  updatedAt: now,
  finishedAt: null,
} as const;

const json = (body: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});

const stubConfig = (page: any) =>
  page.route("**/api/config", (route: any) =>
    route.fulfill(json(config)),
  );

export default {
  title: "QA: sign-in, OAuth errors and the merge confirmation",
  baseUrl: "http://127.0.0.1:5329",
  steps: [
    {
      name: "sign-in lists every enabled service with the last-used one first",
      note: "The config is stubbed so all four designed services render; SoundCloud stays off and absent.",
      run: async (page: any) => {
        await page.context().clearCookies();
        await stubConfig(page);
        await page.goto("/signin");

        await page
          .getByRole("heading", { name: /Pick up where your listening/i })
          .waitFor();
        for (const name of ["Spotify", "Apple Music", "YouTube Music", "Last.fm"]) {
          await page.getByRole("link", { name: new RegExp(name) }).first().waitFor();
        }
        assert.equal(
          await page.getByRole("link", { name: /SoundCloud/ }).count(),
          0,
          "a disabled service is absent from sign-in",
        );
        await page.getByText("Last used", { exact: true }).waitFor();
        await page.getByText(/An account is created the first time/i).waitFor();
        await page.getByRole("link", { name: "Privacy" }).last().waitFor();
        await assertNoHorizontalOverflow(page, "signin");

        await page.unroute("**/api/config");
      },
    },
    {
      name: "starting a sign-in reaches the OAuth route with the browser timezone",
      run: async (page: any) => {
        await stubConfig(page);
        await page.route("**/api/auth/**", (route: any) =>
          route.fulfill({
            status: 200,
            contentType: "text/html",
            body: '<p id="oauth-reached">OAuth route reached</p>',
          }),
        );
        await page.goto("/signin");
        await page.getByRole("link", { name: /Apple Music/ }).first().click();
        await page.waitForURL("**/api/auth/apple-music/start**");
        const url = new URL(page.url());
        assert.equal(url.searchParams.get("intent"), "signin");
        assert.equal(url.searchParams.get("access"), "read");
        assert.equal(url.searchParams.get("return"), "/");
        assert.ok(url.searchParams.get("tz"), "the browser timezone is sent");
        await page.locator("#oauth-reached").waitFor();

        await page.unroute("**/api/auth/**");
        await page.unroute("**/api/config");
      },
    },
    {
      name: "an OAuth error is explained in place and takes focus",
      run: async (page: any) => {
        await stubConfig(page);
        await page.evaluate(() => localStorage.setItem("ss-last-service", "spotify"));

        await page.goto("/signin?error=expired");
        await page
          .getByText("Spotify did not finish signing you in.")
          .waitFor();
        await page.getByText(/The request expired before it came back/i).waitFor();
        assert.equal(
          await page.evaluate(
            () => document.activeElement?.closest('[role="alert"]') !== null,
          ),
          true,
          "focus moves to the error notice",
        );

        for (const [code, copy] of [
          ["access_denied", /You cancelled the sign-in/i],
          ["state_mismatch", /could not confirm it was you/i],
          ["internal", /Something went wrong on our side/i],
        ] as const) {
          await page.goto(`/signin?error=${code}`);
          await page.getByText(copy).waitFor();
        }

        await page.unroute("**/api/config");
      },
    },
    {
      name: "the relogin notice explains a rebuilt session in butter",
      run: async (page: any) => {
        await stubConfig(page);
        await page.evaluate(() => {
          localStorage.setItem("auth", JSON.stringify({ status: "authenticated" }));
          sessionStorage.clear();
        });
        await page.goto("/");
        await page.waitForFunction(() => localStorage.getItem("auth") === null);

        await page.goto("/signin");
        await page.getByText(/We have rebuilt Spotistats/i).waitFor();
        await page.getByText(/Your listening history is safe/i).waitFor();

        await page.goto("/signin?error=relogin");
        await page.getByText(/Your Spotify connection expired/i).waitFor();
        await page
          .getByText(/Sign in again to keep syncing/i)
          .waitFor();

        await page.evaluate(() => sessionStorage.clear());
        await page.unroute("**/api/config");
      },
    },
    {
      name: "a merge offer previews both accounts and what merging does",
      run: async (page: any) => {
        await signIn(page);
        await page.route("**/api/account/merge**", (route: any) => {
          if (route.request().method() === "GET") {
            return route.fulfill(json(preview));
          }

          return route.fulfill(json(job));
        });

        await page.goto("/settings/connections/merge?offer=test-offer");
        await page
          .getByRole("heading", { name: "You already have an account" })
          .waitFor();
        await page
          .getByRole("heading", { name: "Dana Lopez" })
          .waitFor();
        await page.getByText("@danalopez").first().waitFor();
        await page.getByRole("heading", { name: "dana.l" }).waitFor();
        await page.getByText("@dana-l").first().waitFor();
        await page.getByText("Keep this").waitFor();
        await page.getByText("Merged in").waitFor();
        await page.getByText("12,408").first().waitFor();
        await page.getByText("3,160").first().waitFor();
        await page
          .getByRole("listitem")
          .filter({ hasText: "Apple Music" })
          .first()
          .waitFor();
        await page
          .getByRole("heading", { name: /What merging does|What happens/ })
          .waitFor();
        await page
          .getByRole("button", { name: "Merge into this account" })
          .waitFor();
        await assertNoHorizontalOverflow(page, "merge");
      },
    },
    {
      name: "cancel leaves the merge without starting a job",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Cancel" }).click();
        await page.waitForURL("**/settings/connections");
        assert.equal(new URL(page.url()).pathname, "/settings/connections");
      },
    },
    {
      name: "a spent merge link says so instead of showing two accounts",
      run: async (page: any) => {
        await signIn(page);
        await page.route("**/api/account/merge**", (route: any) =>
          route.fulfill(
            json({ _tag: "MergeOfferRejected", reason: "expired" }, 400),
          ),
        );

        await page.goto("/settings/connections/merge?offer=stale");
        await page.getByText("This merge link has expired.").waitFor();
        await page.getByText(/Merge links last ten minutes/i).waitFor();
        await page.getByRole("button", { name: "Back to connections" }).waitFor();
        assert.equal(
          await page.getByRole("button", { name: "Merge into this account" }).count(),
          0,
          "no merge action for a rejected offer",
        );
        await page.unroute("**/api/account/merge**");
        await page.unroute("**/api/jobs/01JOBMERGE**");
      },
    },
    {
      name: "confirming starts the merge job and opens its live page",
      run: async (page: any) => {
        await signIn(page);
        let started = false;
        await page.route("**/api/account/merge**", (route: any) => {
          if (route.request().method() === "GET") {
            return route.fulfill(json(preview));
          }

          started = true;

          return route.fulfill(json(job));
        });

        // The job page reads the record itself (and its live items), so a
        // started job needs both answers as well as the merge POST.
        await page.route("**/api/jobs/01JOBMERGE/items**", (route: any) =>
          route.fulfill(json({ items: [], nextCursor: null })),
        );
        await page.route("**/api/jobs/01JOBMERGE", (route: any) =>
          route.fulfill(json(job)),
        );

        await page.goto("/settings/connections/merge?offer=test-offer");
        await page
          .getByRole("button", { name: "Merge into this account" })
          .click();
        await page.waitForURL("**/library/jobs/01JOBMERGE");
        assert.equal(started, true, "the merge was posted");
        // The job page leads with the transfer's own title and its status, so
        // a queued merge lands on "… Queued" rather than a generic heading.
        const jobHeading = page.locator("main h1");
        await jobHeading.waitFor();
        assert.match(await jobHeading.innerText(), /Queued/i);
        await page.unroute("**/api/account/merge**");
      },
    },
    {
      name: "sign-in and merge fit 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.context().clearCookies();
        await stubConfig(page);
        await page.goto("/signin?error=expired");
        await page
          .getByRole("heading", { name: /Pick up where your listening/i })
          .waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "signin 320 200%");
        await setFontScale(page, 100);

        await signIn(page);
        await page.route("**/api/account/merge**", (route: any) =>
          route.fulfill(json(preview)),
        );
        await page.goto("/settings/connections/merge?offer=test-offer");
        await page
          .getByRole("heading", { name: "You already have an account" })
          .waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "merge 320 200%");
        await setFontScale(page, 100);
        await page.unroute("**/api/account/merge**");
        await page.unroute("**/api/config");
      },
    },
  ],
};
