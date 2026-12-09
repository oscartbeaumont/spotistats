import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import {
  assertNoHorizontalOverflow,
  installConfig,
  json,
  setFontScale,
  signIn,
  writeOnlyCapabilities,
} from "./fixtures.ts";

/**
 * QA: Settings (T33) — profile and username, connection states and the
 * disconnect dialog, data export and account deletion, at both sizes.
 *
 * Every API read and write is stubbed with the fictional account below, so the
 * scenario never touches a music service and can drive states a local dev
 * account cannot easily reach (a reauth-required connection, a disabled
 * service, a paused sync). Signing in is still the real development session.
 */

const now = Date.UTC(2026, 11, 8, 12);

/** The run's own clock, so "2 minutes ago" stays two minutes while it runs. */
const startedAt = Date.now();

const insights = {
  generatedAt: now,
  totals: {
    listens: 1734,
    tracks: 412,
    artists: 96,
    listeningMs: 302_040_000,
    activeDays: 18,
    newTracks: 14,
    firstPlayedAtMs: Date.UTC(2024, 2, 14),
    lastPlayedAtMs: now,
  },
  streak: { current: 3, longest: 9, longestEndedOn: null },
  hours: Array.from({ length: 24 }, () => 0),
  weekdays: [0, 0, 0, 0, 0, 0, 0],
  trend: [],
  trendUnit: "day",
  topTracks: [],
  topArtists: [],
  onePlayTracks: 0,
  lateNightListens: 0,
  busiestDay: null,
} as const;

let profileState: Record<string, unknown> = {
  username: "danalopez",
  isPublic: true,
  showTotals: true,
  showTopArtists: true,
  showTopTracks: true,
  showAvatar: false,
  period: "30d",
  marketingEmails: true,
  contactEmail: "dana@example.test",
  contactEmailVerified: false,
  nextRenameAt: null,
};

const identity = (
  overrides: Record<string, unknown> & { id: string; service: string },
) => ({
  accountId: "account-1",
  externalUserId: `external-${overrides.id}`,
  displayName: "Dana Lopez",
  email: null,
  emailVerified: false,
  avatarUrl: null,
  scopes: "user-read-recently-played",
  status: "active",
  historySync: "on",
  historyConsentedAt: Date.UTC(2024, 2, 14),
  lastSyncAt: startedAt - 2 * 60_000,
  lastError: null,
  createdAt: Date.UTC(2024, 2, 14),
  ...overrides,
});

const spotify = {
  identity: identity({ id: "connection-spotify", service: "spotify" }),
  plays: 1734,
};

const youtube = {
  identity: identity({
    id: "connection-youtube",
    service: "youtube-music",
    displayName: "danalopez@fastmail.com",
    historySync: "off",
    lastSyncAt: null,
    scopes: "https://www.googleapis.com/auth/youtube",
  }),
  plays: 0,
};

const apple = {
  identity: identity({
    id: "connection-apple",
    service: "apple-music",
    displayName: "danalopez@fastmail.com",
    status: "reauth_required",
    historySync: "on",
    lastSyncAt: Date.UTC(2025, 11, 3, 9),
    scopes: "",
  }),
  plays: 90,
};

const lastfm = {
  identity: identity({
    id: "connection-lastfm",
    service: "lastfm",
    displayName: "danalopez",
    historySync: "paused",
    lastSyncAt: Date.UTC(2025, 11, 3, 9),
    scopes: "",
  }),
  plays: 220,
};

const soundcloud = {
  identity: identity({
    id: "connection-soundcloud",
    service: "soundcloud",
    displayName: "Dana Lopez",
    historySync: "on",
    scopes: "",
  }),
  plays: 0,
};

let connectionsState = [spotify, youtube, apple, lastfm, soundcloud];
let connectionsFail = false;

interface Write {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  readonly query: string;
}

const writes: Write[] = [];
const insightRanges: string[] = [];

const detail = (url: URL) => url.pathname.split("/").filter(Boolean).slice(-1)[0] ?? "";

async function stubSettings(page: any) {
  await installConfig(page, {
    services: {
      "apple-music": { enabled: true },
      "youtube-music": { enabled: true, capabilities: writeOnlyCapabilities },
      lastfm: { enabled: true },
      soundcloud: { enabled: false, capabilities: writeOnlyCapabilities },
    },
    features: {
      "feature-transfers": true,
      "feature-public-profiles": true,
    },
  });

  await page.route(/\/api\/profile$/, async (route: any) => {
    const request = route.request();
    const method = request.method();

    if (method === "GET") return route.fulfill(json(profileState));

    const body = request.postDataJSON();
    writes.push({ method, path: "/api/profile", body, query: "" });
    profileState = { ...profileState, ...body };

    return route.fulfill(json(profileState));
  });

  await page.route(/\/api\/profile\/username$/, async (route: any) => {
    const body = route.request().postDataJSON();
    writes.push({ method: "POST", path: "/api/profile/username", body, query: "" });
    profileState = { ...profileState, username: body.username };

    return route.fulfill(json(profileState));
  });

  await page.route(/\/api\/usernames\/[^/]+\/available$/, async (route: any) => {
    const url = new URL(route.request().url());
    const name = decodeURIComponent(url.pathname.split("/").at(-2) ?? "");

    return route.fulfill(
      json(
        name === "takenname"
          ? { available: false, reason: null }
          : { available: true, reason: null },
      ),
    );
  });

  await page.route(/\/api\/stats\/insights/, async (route: any) => {
    const url = new URL(route.request().url());
    insightRanges.push(url.searchParams.get("range") ?? "");

    return route.fulfill(json(insights));
  });

  await page.route(/\/api\/connections(\/.*)?$/, async (route: any) => {
    const request = route.request();
    const method = request.method();
    const url = new URL(request.url());

    if (method === "GET") {
      if (connectionsFail) {
        return route.fulfill({
          status: 502,
          json: {
            _tag: "UpstreamError",
            service: "database",
            message: "Connections are unavailable.",
            status: null,
          },
        });
      }

      return route.fulfill(json({ connections: connectionsState }));
    }

    const id = detail(url);
    const body = method === "PATCH" ? request.postDataJSON() : null;
    const query = url.search;

    writes.push({ method, path: `/api/connections/${id}`, body, query });

    if (method === "PATCH") {
      const found = connectionsState.find((entry) => entry.identity.id === id);

      if (found === undefined) return route.fulfill({ status: 404, json: {} });

      found.identity = { ...found.identity, ...body };

      return route.fulfill(json(found));
    }

    const deletedPlays = query.includes("deleteHistory=true")
      ? (connectionsState.find((entry) => entry.identity.id === id)?.plays ?? 0)
      : 0;

    connectionsState = connectionsState.filter((entry) => entry.identity.id !== id);

    return route.fulfill(json({ deletedPlays }));
  });

  await page.route(/\/api\/stats\/export\.json$/, (route: any) =>
    route.fulfill(json({ exportedAt: now, playCount: 0, plays: [] })),
  );

  await page.route(/\/api\/stats\/export\.csv$/, (route: any) =>
    route.fulfill({
      status: 200,
      contentType: "text/csv; charset=utf-8",
      body: "played_at,track\n2026-12-08T12:00:00Z,Neon Hours\n",
    }),
  );

  await page.route(/\/api\/account(\?.*)?$/, async (route: any) => {
    const url = new URL(route.request().url());
    writes.push({
      method: route.request().method(),
      path: "/api/account",
      body: null,
      query: url.search,
    });

    return route.fulfill(json({ deleted: true }));
  });
}

const lastWrite = () => writes[writes.length - 1];

export default {
  title: "QA: settings — profile, connections, data and deletion",
  baseUrl: "http://127.0.0.1:5334",
  steps: [
    {
      name: "signs in with all five services and opens the profile",
      note: "The config and profile reads are stubbed; public profiles are on so the whole section renders.",
      run: async (page: any) => {
        await stubSettings(page);
        await signIn(page, {
          services: [
            "spotify",
            "apple-music",
            "youtube-music",
            "lastfm",
            "soundcloud",
          ],
          at: "/settings/profile",
        });

        await page.getByRole("heading", { name: "Settings" }).waitFor();
        await page.getByLabel("Display name").waitFor();
        await page.getByRole("heading", { name: "Public page" }).waitFor();
        await assertNoHorizontalOverflow(page, "settings profile");
      },
    },
    {
      name: "saves the display name on Enter",
      run: async (page: any) => {
        const field = page.getByLabel("Display name");

        assert.equal(await field.inputValue(), "Dana Lopez");
        await field.fill("Dana L.");

        const saved = page.waitForRequest(
          (request: any) =>
            request.url().endsWith("/api/profile") &&
            request.method() === "PUT",
        );

        await field.press("Enter");
        const request = await saved;

        assert.deepEqual(request.postDataJSON(), { displayName: "Dana L." });
        await page.getByText("Saved", { exact: true }).waitFor();
      },
    },
    {
      name: "explains an invalid username and claims an available one",
      run: async (page: any) => {
        const field = page.getByLabel("Username", { exact: true });

        await field.fill("ab");
        await page
          .getByText("Use between 3 and 20 characters.")
          .waitFor();

        await field.fill("admin");
        await page.getByText(/official|forbidden/i).waitFor();

        await field.fill("takenname");
        await page.getByText("That name is taken. Try another.").waitFor();

        await field.fill("neonhours");
        await page.getByText("Available", { exact: true }).waitFor();

        const claimed = page.waitForRequest(
          (request: any) =>
            request.url().endsWith("/api/profile/username") &&
            request.method() === "POST",
        );

        await page.getByRole("button", { name: "Save username" }).click();
        const request = await claimed;

        assert.deepEqual(request.postDataJSON(), { username: "neonhours" });
        await page.getByText("Username saved").waitFor();
        await page.getByText("@neonhours").first().waitFor();
      },
    },
    {
      name: "toggles the public blocks and retargets the preview period",
      run: async (page: any) => {
        const publicToggle = page.getByRole("switch", { name: "Public profile" });

        assert.equal(await publicToggle.getAttribute("aria-checked"), "true");

        const hidden = page.waitForRequest(
          (request: any) =>
            request.url().endsWith("/api/profile") &&
            request.method() === "PUT",
        );

        await publicToggle.click();
        assert.deepEqual((await hidden).postDataJSON(), { isPublic: false });
        await publicToggle.click();

        insightRanges.length = 0;
        const period = page.waitForRequest(
          (request: any) =>
            request.url().endsWith("/api/profile") &&
            request.method() === "PUT",
        );
        const refreshed = page.waitForResponse(
          (response: any) =>
            response.url().includes("/api/stats/insights") &&
            response.url().includes("range=1y"),
        );

        await page.getByText("1 year", { exact: true }).click();
        assert.deepEqual((await period).postDataJSON(), { period: "1y" });
        await refreshed;
        assert.ok(insightRanges.includes("1y"));

        const topArtists = page.getByRole("switch", { name: "Top artists" });
        const topArtistsWrite = page.waitForRequest(
          (request: any) =>
            request.url().endsWith("/api/profile") &&
            request.method() === "PUT",
        );

        await topArtists.click();
        assert.deepEqual((await topArtistsWrite).postDataJSON(), {
          showTopArtists: false,
        });
        await topArtists.click();

        // The preview uses the same numbers as the overview tiles.
        await page.getByText("1,734", { exact: true }).first().waitFor();
        await page.getByText("83.9h", { exact: true }).first().waitFor();
      },
    },
    {
      name: "copies the public link",
      run: async (page: any) => {
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        await page.getByRole("button", { name: "Copy link" }).click();
        await page.getByText("Link copied").waitFor();

        const text = await page.evaluate(() => navigator.clipboard.readText());

        assert.match(text, /\/@neonhours$/);

        // The Share button is T34's menu, so Settings keeps every target.
        // Headless reports a Web Share API that never resolves; hide it so the
        // fallback menu is what opens.
        await page.evaluate(() => {
          Object.defineProperty(navigator, "share", {
            value: undefined,
            configurable: true,
          });
        });
        await page.getByRole("button", { name: "Share", exact: true }).click();
        await page.getByText("Share your profile").waitFor();
        await page.getByRole("menuitem", { name: /Copy link/ }).waitFor();
        await page.getByRole("menuitem", { name: /Download image/ }).waitFor();
        await page.keyboard.press("Escape");
        await page.getByText("Share your profile").waitFor({ state: "hidden" });
      },
    },
    {
      name: "shows each connection's state, sync copy and permissions",
      run: async (page: any) => {
        await page.goto("/settings/connections");
        await page.getByRole("heading", { name: "Spotify", exact: true }).waitFor();
        await page
          .getByRole("heading", { name: "Apple Music", exact: true })
          .waitFor();

        for (const label of ["Spotify", "Apple Music", "YouTube Music", "Last.fm", "SoundCloud"]) {
          await page.getByRole("heading", { name: label, exact: true }).waitFor();
        }

        assert.equal(await page.getByText("Connected", { exact: true }).count(), 2);
        assert.equal(
          await page.getByText("Needs reconnect", { exact: true }).count(),
          1,
        );
        assert.equal(await page.getByText("Paused", { exact: true }).count(), 2);

        await page
          .getByText("History sync on · last sync 2 minutes ago", { exact: true })
          .first()
          .waitFor();
        await page
          .getByText("History sync off — this service writes playlists only.")
          .waitFor();
        await page
          .getByText("History sync paused — reconnect to resume.")
          .waitFor();
        await page
          .getByText("History sync paused since 3 Dec.")
          .waitFor();
        await page
          .getByText("SoundCloud is unavailable right now, so nothing is syncing.")
          .waitFor();

        // Only connections missing their OAuth write scopes offer the link.
        assert.equal(await page.getByText("Allow playlist access").count(), 2);
        assert.equal(await page.getByText("Can create playlists").count(), 3);
        assert.equal(await page.getByText("Read only").count(), 2);
        assert.equal(
          await page.getByText("Added 14 Mar 2024", { exact: true }).count(),
          5,
        );
        await assertNoHorizontalOverflow(page, "settings connections");
      },
    },
    {
      name: "turns Spotify history sync off and on again",
      run: async (page: any) => {
        const toggle = page.getByRole("switch", {
          name: "History sync for Spotify",
        });

        assert.equal(await toggle.getAttribute("aria-checked"), "true");

        const off = page.waitForRequest(
          (request: any) =>
            request.url().includes("/api/connections/connection-spotify") &&
            request.method() === "PATCH",
        );

        await toggle.click();
        assert.deepEqual((await off).postDataJSON(), { historySync: "off" });
        await page
          .getByText("History sync off · new plays are not recorded")
          .waitFor();

        await toggle.click();
        await page
          .getByText("History sync on · last sync 2 minutes ago", { exact: true })
          .first()
          .waitFor();
      },
    },
    {
      name: "asks what happens to the plays before disconnecting",
      run: async (page: any) => {
        const card = page
          .locator("li")
          .filter({ has: page.getByRole("heading", { name: "Spotify", exact: true }) });

        await card.getByRole("button", { name: "Disconnect" }).click();

        const dialog = page.getByRole("dialog", { name: "Disconnect Spotify?" });

        await dialog.waitFor();
        await dialog
          .getByText("You have 1,734 plays from Spotify. Choose what happens to them.")
          .waitFor();
        assert.equal(
          await dialog.getByRole("radio", { name: /Keep history from Spotify/ }).isChecked(),
          true,
          "keeping history is the default",
        );

        await dialog.getByText("Also delete 1,734 plays from Spotify").click();

        const removed = page.waitForRequest(
          (request: any) =>
            request.url().includes("/api/connections/connection-spotify") &&
            request.method() === "DELETE",
        );

        await dialog.getByRole("button", { name: "Disconnect Spotify" }).click();
        const request = await removed;

        assert.match(request.url(), /deleteHistory=true/);
        await page.getByText("Spotify disconnected").waitFor();
        await page.getByText("1,734 plays were deleted.").waitFor();
        assert.equal(
          await page
            .locator("li")
            .filter({
              has: page.getByRole("heading", { name: "Spotify", exact: true }),
            })
            .count(),
          0,
          "the connected Spotify card is gone",
        );
        await page.getByText("Not connected", { exact: true }).waitFor();
      },
    },
    {
      name: "keeping the plays is the other disconnect outcome",
      run: async (page: any) => {
        const card = page.locator("li").filter({
          has: page.getByRole("heading", { name: "Last.fm", exact: true }),
        });

        await card.getByRole("button", { name: "Disconnect" }).click();

        const dialog = page.getByRole("dialog", { name: "Disconnect Last.fm?" });

        await dialog.waitFor();
        assert.equal(
          await dialog
            .getByRole("radio", { name: /Keep history from Last.fm/ })
            .isChecked(),
          true,
          "keeping history is still the default",
        );
        assert.match(
          await dialog.innerText(),
          /220 plays stay in your[\s\S]*account/,
        );

        const removed = page.waitForRequest(
          (request: any) =>
            request.url().includes("/api/connections/connection-lastfm") &&
            request.method() === "DELETE",
        );

        await dialog.getByRole("button", { name: "Disconnect Last.fm" }).click();
        const request = await removed;

        assert.match(request.url(), /deleteHistory=false/);
        await page.getByText("Last.fm disconnected").waitFor();
        await page.getByText("Your plays were kept.").waitFor();
        assert.equal(
          await page
            .locator("li")
            .filter({
              has: page.getByRole("heading", { name: "Last.fm", exact: true }),
            })
            .count(),
          0,
          "the connected Last.fm card is gone",
        );
      },
    },
    {
      name: "refuses to disconnect the last service and says why",
      run: async (page: any) => {
        connectionsState = [spotify];
        await page.goto("/settings/connections");
        await page.getByRole("heading", { name: "Spotify", exact: true }).waitFor();
        await page.getByText("You can't disconnect your only service").waitFor();

        assert.equal(
          await page.getByRole("button", { name: "Disconnect" }).isDisabled(),
          true,
        );
        await page
          .getByText("You sign in with it. Connect another service first, then you can disconnect either one.")
          .waitFor();
      },
    },
    {
      name: "a failed connection load is retryable",
      run: async (page: any) => {
        connectionsFail = true;
        await page.goto("/settings/connections");
        await page
          .getByRole("alert")
          .getByText("Couldn't load your connections")
          .waitFor();

        const retry = page.getByRole("button", { name: "Retry" });

        await retry.waitFor();
        connectionsFail = false;
        await retry.click();
        await page.getByRole("heading", { name: "Spotify", exact: true }).waitFor();
      },
    },
    {
      name: "offers every other enabled service as a second connection",
      run: async (page: any) => {
        // Every other enabled service is offered as a second connection.
        const connect = page.getByRole("link", { name: "Connect", exact: true });

        assert.equal(await connect.count(), 3);
        assert.match(
          (await connect.first().getAttribute("href")) ?? "",
          /\/api\/auth\/[^/]+\/start\?intent=link/,
        );
      },
    },
    {
      name: "exports plays as JSON and CSV",
      run: async (page: any) => {
        connectionsState = [spotify, youtube, apple, lastfm, soundcloud];
        profileState = { ...profileState, username: "danalopez" };

        await page.goto("/settings/data");
        await page.getByRole("heading", { name: "Export your plays" }).waitFor();

        const jsonResponse = page.waitForResponse((response: any) =>
          response.url().includes("/api/stats/export.json"),
        );

        const [jsonDownload] = await Promise.all([
          page.waitForEvent("download", { timeout: 5_000 }).catch(() => null),
          page.getByRole("button", { name: "Download JSON" }).click(),
        ]);
        assert.ok(jsonDownload, "the JSON download starts");
        assert.match(
          jsonDownload.suggestedFilename(),
          /^spotistats-plays-\d{4}-\d{2}-\d{2}\.json$/,
        );

        const exported = JSON.parse(
          await readFile(await jsonDownload.path(), "utf8"),
        );

        assert.equal(exported.playCount, 0);
        assert.deepEqual(exported.plays, []);

        assert.equal((await jsonResponse).status(), 200);
        await page.getByText("Export ready").first().waitFor();

        const csvResponse = page.waitForResponse((response: any) =>
          response.url().includes("/api/stats/export.csv"),
        );

        const [csvDownload] = await Promise.all([
          page.waitForEvent("download", { timeout: 5_000 }).catch(() => null),
          page.getByRole("button", { name: "Download CSV" }).click(),
        ]);
        assert.ok(csvDownload, "the CSV download starts");
        assert.match(
          csvDownload.suggestedFilename(),
          /^spotistats-plays-\d{4}-\d{2}-\d{2}\.csv$/,
        );
        assert.match(
          await readFile(await csvDownload.path(), "utf8"),
          /^played_at,track/,
        );

        assert.equal((await csvResponse).status(), 200);
        await page.getByText("Export ready").first().waitFor();
      },
    },
    {
      name: "a failed profile read keeps deletion available and says why",
      run: async (page: any) => {
        await page.unroute(/\/api\/profile$/);
        await page.route(/\/api\/profile$/, (route: any) =>
          route.fulfill({
            status: 502,
            json: {
              _tag: "UpstreamError",
              service: "database",
              message: "The profile is unavailable.",
              status: null,
            },
          }),
        );

        await page.goto("/settings/data");
        await page.getByRole("heading", { name: "Delete account" }).waitFor();

        // The failure belongs to the section, not to the delete card.
        const alert = page
          .getByRole("alert")
          .filter({ hasText: "Couldn't read your profile" });

        await alert.waitFor();
        assert.equal(await alert.getByRole("button", { name: "Retry" }).count(), 1);
        await page
          .getByText(/couldn't load your username to check against/i)
          .waitFor();

        const confirm = page.getByLabel(/Type delete to confirm/);

        await confirm.fill("delete");
        assert.equal(
          await page.getByRole("button", { name: "Delete my account" }).isDisabled(),
          false,
        );
      },
    },
    {
      name: "deletes the account only on a matching name",
      run: async (page: any) => {
        // Restore the working profile read and reload, so deletion starts
        // from the loaded state rather than the failure the previous step
        // deliberately left on screen.
        await page.unroute(/\/api\/profile$/);
        await stubSettings(page);
        await page.goto("/settings/data");
        await page
          .getByLabel(/Type your username or delete to confirm/)
          .waitFor();
        await page.getByRole("heading", { name: "Delete account" }).waitFor();

        const remove = page.getByRole("button", { name: "Delete my account" });
        const confirm = page.getByLabel(/Type your username or delete to confirm/);

        assert.equal(await remove.isDisabled(), true);
        await confirm.fill("wrongword");
        assert.equal(await remove.isDisabled(), true);
        await confirm.fill("delete");
        assert.equal(await remove.isDisabled(), false);
        await confirm.fill("danalopez");
        assert.equal(await remove.isDisabled(), false);
        await confirm.fill("delete");

        const deleted = page.waitForRequest(
          (request: any) =>
            request.url().includes("/api/account") &&
            request.method() === "DELETE",
        );

        await remove.click();
        const request = await deleted;

        assert.match(request.url(), /confirm=delete/);
        await page.waitForURL((url: URL) => url.pathname === "/");
        await page
          .getByRole("heading", { name: /Keep a full history of your listening/ })
          .waitFor();
      },
    },
    {
      name: "fits a 390px phone on all three sections",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await signIn(page, {
          services: ["spotify", "lastfm"],
          at: "/settings/profile",
        });
        await page.getByText("Public page").waitFor();
        await assertNoHorizontalOverflow(page, "settings profile 390");

        await page.goto("/settings/connections");
        await page.getByRole("heading", { name: "Spotify", exact: true }).waitFor();
        await assertNoHorizontalOverflow(page, "settings connections 390");

        await page.goto("/settings/data");
        await page.getByRole("heading", { name: "Delete account" }).waitFor();
        await assertNoHorizontalOverflow(page, "settings data 390");
      },
    },
    {
      name: "fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 900 });
        await page.goto("/settings/profile");
        await page.getByText("Public page").waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "settings profile 320 at 200%");

        await page.goto("/settings/connections");
        await page.getByRole("heading", { name: "Spotify", exact: true }).waitFor();
        await assertNoHorizontalOverflow(page, "settings connections 320 at 200%");
      },
    },
    {
      name: "hides the public profile controls while the feature is off",
      note: "A later config stub turns the feature off; the dev server's own override has it on.",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await installConfig(page, {
          features: { "feature-public-profiles": false },
        });
        await signIn(page, { services: ["spotify"], at: "/settings/profile" });

        await page.getByLabel("Display name").waitFor();
        assert.equal(await page.getByText("Public page").count(), 0);
        assert.equal(
          await page.getByLabel("Username", { exact: true }).count(),
          0,
        );
        await page.getByText("Public profile", { exact: true }).waitFor({
          state: "detached",
        });
        await assertNoHorizontalOverflow(page, "settings profile, profiles off");
      },
    },
  ],
};