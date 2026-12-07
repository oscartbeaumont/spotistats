import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  setFontScale,
  signIn,
  stubAccount,
  stubSpotify,
} from "./fixtures.ts";

const catalogTrack = (index: number) => ({
  id: `rec-${index}`,
  name: `Fresh Find ${index}`,
  artists: [{ id: `artist-${index}`, name: `New Artist ${index}` }],
  album: { images: [] },
  external_urls: { spotify: `https://open.spotify.com/track/rec-${index}` },
  is_playable: true,
});

const recommendations = [catalogTrack(1), catalogTrack(2), catalogTrack(3)];

const stubDiscovery = async (page: any, options: any = {}) => {
  await stubSpotify(page, {
    recommendations,
    savedFlags: (ids: string[]) => ids.map(() => false),
    createPlaylist: { id: "created-playlist", external_urls: { spotify: "https://open.spotify.com/playlist/created" } },
    setTracks: { snapshot_id: "snapshot" },
    ...options,
  });
  await stubAccount(page, {
    discoveryHistory: () => ({ status: 200, body: { seeds: ["seed-1", "seed-2"], rediscovery: [] } }),
    discoveryKnown: () => ({ status: 200, body: [] }),
  });
};

const generate = async (page: any) => {
  await page.goto("/discover");
  await page.getByRole("button", { name: "Generate selection" }).waitFor();
  await page.getByRole("button", { name: "Generate selection" }).click();
  await page.getByRole("heading", { name: /Your selection — 3 tracks/ }).waitFor();
};

export default {
  title: "QA: discovery generation, review and playlist saving",
  baseUrl: "http://127.0.0.1:5173",
  steps: [
    {
      name: "generate builds a reviewable selection from Spotify",
      run: async (page: any) => {
        await signIn(page);
        await stubDiscovery(page);
        await generate(page);
        assert.match(await page.locator("main").innerText(), /FRESH FIND 1/i);
        assert.equal(await page.getByRole("button", { name: "Remove Fresh Find 1" }).isVisible(), true);
        assert.equal(await page.getByRole("button", { name: "Create private Spotify playlist" }).count(), 0);
        await assertNoHorizontalOverflow(page, "discover desktop");
      },
    },
    {
      name: "a selected track can be removed and the name renamed",
      run: async (page: any) => {
        await page.getByRole("button", { name: "Remove Fresh Find 1" }).click();
        await page.getByRole("heading", { name: /Your selection — 2 tracks/ }).waitFor();
        const name = page.getByLabel("Playlist name");
        await name.fill("Road Trip Finds");
        assert.equal(await name.inputValue(), "Road Trip Finds");
        assert.equal(await page.evaluate(() => {
          const draft = JSON.parse(sessionStorage.getItem("spotistats-discovery-draft") ?? "null");
          return draft?.name;
        }), "Road Trip Finds");
      },
    },
    {
      name: "without playlist permission the save action asks to reconnect",
      run: async (page: any) => {
        await page.getByText(/Saving needs your permission to create private Spotify playlists/).waitFor();
        assert.equal(await page.getByRole("button", { name: "Allow private playlists" }).isVisible(), true);
        assert.equal(await page.getByRole("button", { name: /Create private Spotify playlist/ }).count(), 0);
      },
    },
    {
      name: "granted playlist permission saves a private playlist",
      note: "The auth session already carries playlist-modify-private, so creation and filling run.",
      run: async (page: any) => {
        await page.evaluate(() => {
          const auth = JSON.parse(localStorage.getItem("auth") ?? "{}");
          auth.scopes = ["user-library-read", "playlist-modify-private"];
          localStorage.setItem("auth", JSON.stringify(auth));
        });
        await generate(page);
        await page.getByLabel("Playlist name").fill("Road Trip Finds");
        await page.getByRole("button", { name: /Create private Spotify playlist/ }).click();
        await page.getByText(/Playlist saved\./).waitFor();
        assert.equal(await page.getByRole("link", { name: /Open in Spotify/ }).isVisible(), true);
      },
    },
    {
      name: "blocked tab storage warns without discarding the selection",
      run: async (page: any) => {
        await page.addInitScript(() => {
          const setItem = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key: string, value: string) {
            if (this === window.sessionStorage) {
              throw new DOMException("Storage is blocked", "SecurityError");
            }
            return setItem.call(this, key, value);
          };
        });
        await stubDiscovery(page);
        await generate(page);
        await page.getByText(/Your selection couldn't be saved in this tab/).waitFor();
        assert.match(await page.locator("main").innerText(), /FRESH FIND 1/i);
      },
    },
    {
      name: "discover fits a 390px phone",
      run: async (page: any) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.getByRole("heading", { name: /Your selection — 3 tracks/ }).waitFor();
        await assertNoHorizontalOverflow(page, "discover 390");
      },
    },
    {
      name: "discover fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "discover 320 200%");
      },
    },
  ],
};
