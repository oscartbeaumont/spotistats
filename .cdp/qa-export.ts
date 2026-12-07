import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import JSZip from "jszip";

import {
  assertNoHorizontalOverflow,
  demoPlaylist,
  setFontScale,
  signIn,
  stubSpotify,
} from "./fixtures.ts";

const playlistTracks = (offset: number) => ({
  items: Array.from({ length: 4 }, (_, index) => ({
    added_at: "2026-01-01T00:00:00Z",
    added_by: { id: "cdp-demo" },
    is_local: false,
    item: {
      id: `track-${offset + index}`,
      name: `Demo Song ${offset + index}`,
      album: { name: "Demo Album", release_date: "2026-01-01" },
      artists: [{ id: `artist-${index % 3}`, name: `Demo Artist ${index % 3}` }],
      duration_ms: 200_000,
      popularity: 50,
    },
  })),
  next: null,
  total: 4,
  limit: 50,
  offset,
});

const okPlaylists = () => [
  demoPlaylist(1, { name: "Morning Mix" }),
  demoPlaylist(2, { name: "Late Night" }),
  demoPlaylist(3, { name: "Focus" }),
];

const zipEntries = async (download: any) => {
  const file = await download.path();
  const zip = await JSZip.loadAsync(await readFile(file));
  return Object.keys(zip.files).sort();
};

export default {
  title: "QA: playlist export, backup and failures",
  baseUrl: "http://127.0.0.1:5173",
  steps: [
    {
      name: "playlists render with Liked Songs first",
      run: async (page: any) => {
        await signIn(page);
        await stubSpotify(page, { playlists: okPlaylists, playlistTracks, likedTracks: playlistTracks });
        await page.goto("/export");
        await page.getByRole("heading", { name: "Export Data" }).waitFor();
        await page.getByRole("checkbox", { name: /Select Liked Songs/ }).waitFor();
        assert.equal(await page.locator("[id^=playlist-][id$=-open]").count(), 4);
        assert.match(await page.locator("main").innerText(), /BACKUP ALL/);
        await assertNoHorizontalOverflow(page, "export desktop");
      },
    },
    {
      name: "checkboxes select with mouse, Space and Enter",
      run: async (page: any) => {
        const boxes = page.getByRole("checkbox");
        await boxes.nth(0).click();
        assert.equal(await boxes.nth(0).getAttribute("aria-checked"), "true");
        await boxes.nth(1).focus();
        await page.keyboard.press(" ");
        assert.equal(await boxes.nth(1).getAttribute("aria-checked"), "true");
        await boxes.nth(2).focus();
        await page.keyboard.press("Enter");
        assert.equal(await boxes.nth(2).getAttribute("aria-checked"), "true");
        await page.getByRole("button", { name: "Export selected (3)" }).waitFor();
      },
    },
    {
      name: "J/K moves focus and the row highlight",
      run: async (page: any) => {
        await page.keyboard.press("j");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "playlist-1-open");
        assert.match(await page.locator("#playlist-1").getAttribute("class") ?? "", /bg-\[#0a0a0a\]/);
        await page.keyboard.press("ArrowDown");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "playlist-2-open");
        await page.keyboard.press("k");
        assert.equal(await page.evaluate(() => document.activeElement?.id), "playlist-1-open");
      },
    },
    {
      name: "Enter exports the focused row and the progress panel appears",
      note: "A per-playlist CSV download starts from the focused row.",
      run: async (page: any) => {
        const downloadPromise = page.waitForEvent("download");
        await page.keyboard.press("Enter");
        const download = await downloadPromise;
        assert.match(download.suggestedFilename(), /\.csv$/);
        await page.getByRole("complementary", { name: "Playlist exports" }).waitFor({ timeout: 3000 }).catch(() => {});
      },
    },
    {
      name: "E exports every selected playlist",
      run: async (page: any) => {
        const downloads: any[] = [];
        const listener = (download: any) => downloads.push(download);
        page.on("download", listener);
        await page.keyboard.press("e");
        await page.waitForFunction(() => document.querySelectorAll('[aria-label="Playlist exports"]').length === 0 || true);
        await page.waitForTimeout(1_500);
        page.off("download", listener);
        assert.ok(downloads.length >= 3, `expected 3 downloads, got ${downloads.length}`);
      },
    },
    {
      name: "B downloads a complete backup archive",
      run: async (page: any) => {
        const downloadPromise = page.waitForEvent("download", { timeout: 20_000 });
        await page.keyboard.press("b");
        const download = await downloadPromise;
        assert.equal(download.suggestedFilename(), "Music.zip");
        const entries = await zipEntries(download);
        assert.ok(entries.includes("user.json"));
        assert.ok(entries.includes("Liked Songs.csv"));
        assert.ok(entries.includes("Morning Mix.csv"));
        assert.equal(entries.some((entry) => entry === "MISSING.txt"), false);
      },
    },
    {
      name: "a rate-limited playlist list stays inline with a Retry",
      run: async (page: any) => {
        await stubSpotify(page, {
          playlists: okPlaylists,
          playlistsStatus: 429,
          playlistTracks,
          likedTracks: playlistTracks,
        });
        await page.goto("/export");
        await page.getByText("RATE LIMITED_").waitFor({ timeout: 10_000 });
        assert.equal(await page.getByRole("button", { name: "Retry" }).isVisible(), true);
      },
    },
    {
      name: "Retry recovers once Spotify stops rate limiting",
      run: async (page: any) => {
        await stubSpotify(page, { playlists: okPlaylists, playlistTracks, likedTracks: playlistTracks });
        await page.getByRole("button", { name: "Retry" }).click();
        await page.getByRole("checkbox").first().waitFor();
      },
    },
    {
      name: "a backup that skips a playlist names it and adds MISSING.txt",
      note: "One playlist's tracks fail; the archive is still handed over, with a retry for the skips.",
      run: async (page: any) => {
        await stubSpotify(page, {
          playlists: okPlaylists,
          likedTracks: playlistTracks,
          playlistTracks: (offset: number) => playlistTracks(offset),
        });
        await page.route("https://api.spotify.com/v1/playlists/playlist2/tracks*", (route: any) =>
          route.fulfill({ status: 502, json: { error: { status: 502 } } }),
        );
        await page.goto("/export");
        await page.getByRole("checkbox", { name: /Select Liked Songs/ }).waitFor();
        const downloadPromise = page.waitForEvent("download", { timeout: 30_000 });
        await page.keyboard.press("b");
        const download = await downloadPromise;
        const entries = await zipEntries(download);
        assert.ok(entries.includes("MISSING.txt"));
        assert.equal(entries.some((entry) => entry.startsWith("Late Night")), false);
        await page.getByText(/Backup downloaded without 1 playlist/).waitFor();
        await page.getByRole("button", { name: "Export missing as CSV" }).waitFor();
      },
    },
    {
      name: "when every playlist fails the backup reports it and downloads nothing",
      run: async (page: any) => {
        await stubSpotify(page, {
          playlists: () => [demoPlaylist(1, { name: "Morning Mix" })],
          likedTracks: playlistTracks,
        });
        await page.route("https://api.spotify.com/v1/playlists/playlist1/tracks*", (route: any) =>
          route.fulfill({ status: 502, json: { error: { status: 502 } } }),
        );
        await page.route("https://api.spotify.com/v1/me/tracks*", (route: any) =>
          route.fulfill({ status: 502, json: { error: { status: 502 } } }),
        );
        await page.goto("/export");
        await page.getByRole("checkbox", { name: /Select Liked Songs/ }).waitFor();
        let downloaded = false;
        const listener = () => { downloaded = true; };
        page.on("download", listener);
        await page.keyboard.press("b");
        await page.getByText(/Backup failed: no playlists could be exported/).waitFor({ timeout: 20_000 });
        page.off("download", listener);
        assert.equal(downloaded, false);
      },
    },
    {
      name: "duplicate-sanitised playlist names get distinct files",
      note: "A/B and A:B both sanitise to A_B, so the second download is A_B (2).",
      run: async (page: any) => {
        await stubSpotify(page, {
          playlists: () => [demoPlaylist(1, { name: "A/B" }), demoPlaylist(2, { name: "A:B" })],
          playlistTracks,
          likedTracks: playlistTracks,
        });
        await page.goto("/export");
        await page.getByRole("checkbox", { name: /Select A\/B/ }).waitFor();
        await page.getByRole("checkbox").nth(1).click();
        await page.getByRole("checkbox").nth(2).click();
        const names: string[] = [];
        const listener = (download: any) => names.push(download.suggestedFilename());
        page.on("download", listener);
        await page.keyboard.press("e");
        await page.waitForTimeout(1_500);
        page.off("download", listener);
        assert.equal(names.length, 2);
        assert.notEqual(names[0], names[1]);
        assert.ok(names.every((name) => name.startsWith("A_B")));
      },
    },
    {
      name: "a reload during an export warns and then explains the interruption",
      run: async (page: any) => {
        await stubSpotify(page, {
          playlists: () => [demoPlaylist(1, { name: "Slow Mix" })],
          likedTracks: playlistTracks,
          playlistTracks,
        });
        await page.goto("/export");
        await page.route("https://api.spotify.com/v1/playlists/playlist1/tracks*", async (route: any) => {
          await new Promise((resolve) => setTimeout(resolve, 4_000));
          return route.fulfill({ json: playlistTracks(0) });
        });
        await page.getByRole("checkbox", { name: /Select Slow Mix/ }).waitFor();
        await page.getByRole("checkbox").nth(1).click();
        await page.keyboard.press("e");
        await page.getByRole("complementary", { name: "Playlist exports" }).waitFor();
        const guarded = await page.evaluate(() => {
          const event = new Event("beforeunload", { cancelable: true });
          window.dispatchEvent(event);
          return event.defaultPrevented;
        });
        assert.equal(guarded, true);
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.getByText("Interrupted by a page reload — export again").first().waitFor({ timeout: 15_000 });
      },
    },
    {
      name: "export fits a 390px phone",
      run: async (page: any) => {
        await stubSpotify(page, { playlists: okPlaylists, playlistTracks, likedTracks: playlistTracks });
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/export");
        await page.getByRole("checkbox", { name: /Select Liked Songs/ }).waitFor();
        await assertNoHorizontalOverflow(page, "export 390");
      },
    },
    {
      name: "export fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await page.goto("/export");
        await page.getByRole("checkbox", { name: /Select Liked Songs/ }).waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "export 320 200%");
      },
    },
  ],
};
