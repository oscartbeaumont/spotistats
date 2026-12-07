import assert from "node:assert/strict";

import {
  assertNoHorizontalOverflow,
  sampleInsights,
  setFontScale,
  signIn,
  stubAccount,
  stubSpotify,
  trackingStatus,
} from "./fixtures.ts";

const welcome = (page: any, query = "?stats=enabled") => page.goto(`/${query}`);

const noPlays = () => trackingStatus({
  enabled: true,
  lastSuccessAt: null,
  lastPlayedAtMs: null,
  listenCount: 0,
  recent: [],
});

export default {
  title: "QA: first-sync welcome panel, every phase",
  baseUrl: "http://127.0.0.1:5173",
  steps: [
    {
      name: "connecting waits on the first status read",
      run: async (page: any) => {
        await signIn(page);
        await stubSpotify(page);
        await stubAccount(page, {
          status: () => new Promise(() => {}),
          insights: () => new Promise(() => {}),
        });
        await welcome(page);
        await page.getByRole("heading", { name: "Connecting your account" }).waitFor();
        await page.getByText("Reading what sync has stored so far.").waitFor();
      },
    },
    {
      name: "syncing narrates the import and a pending insights load",
      run: async (page: any) => {
        await stubAccount(page, {
          status: () => ({ status: 200, body: noPlays() }),
          insights: () => new Promise(() => {}),
        });
        await welcome(page);
        await page.getByRole("heading", { name: "Importing your last 50 plays" }).waitFor();
        assert.match(await page.locator("main").innerText(), /Importing recent plays/i);
      },
    },
    {
      name: "ready shows the stored count and a working insights jump",
      run: async (page: any) => {
        await stubAccount(page, {
          status: () => ({ status: 200, body: trackingStatus() }),
          insights: () => ({ status: 200, body: sampleInsights() }),
        });
        await welcome(page);
        await page.getByRole("heading", { name: "Your listening history is live" }).waitFor();
        assert.match(await page.locator("main").innerText(), /1,734 plays/i);
        await page.getByRole("button", { name: "See your insights ↓" }).click();
        assert.equal(await page.getByRole("button", { name: "Dismiss" }).isVisible(), true);
      },
    },
    {
      name: "ready with insights still pending disables the jump",
      run: async (page: any) => {
        await stubAccount(page, {
          status: () => ({ status: 200, body: trackingStatus() }),
          insights: () => new Promise(() => {}),
        });
        await welcome(page);
        await page.getByRole("heading", { name: "Your listening history is live" }).waitFor();
        await page.getByText("Insights are still loading").waitFor();
      },
    },
    {
      name: "empty says Spotify had no recent plays once polling gives up",
      run: async (page: any) => {
        await page.clock.install();
        await stubAccount(page, {
          status: () => ({ status: 200, body: trackingStatus({ lastSuccessAt: Date.now(), listenCount: 0, recent: [] }) }),
        });
        await welcome(page);
        await page.getByRole("heading", { name: "Importing your last 50 plays" }).waitFor();
        await page.clock.runFor(61_000);
        await page.getByRole("heading", { name: "No recent plays to import" }).waitFor();
      },
    },
    {
      name: "slow offers to ask Spotify again after the polling budget",
      run: async (page: any) => {
        await stubAccount(page, {
          status: () => ({ status: 200, body: noPlays() }),
        });
        await welcome(page);
        await page.getByRole("heading", { name: "Importing your last 50 plays" }).waitFor();
        await page.clock.runFor(61_000);
        await page.getByRole("heading", { name: "Still waiting on Spotify" }).waitFor();
        assert.equal(await page.getByRole("button", { name: "Refresh now" }).isVisible(), true);
      },
    },
    {
      name: "failed reports Spotify's first error and offers a retry",
      run: async (page: any) => {
        await stubAccount(page, {
          status: () => ({ status: 200, body: trackingStatus({ lastSuccessAt: null, listenCount: 0, lastError: "Spotify said no.", recent: [] }) }),
        });
        await welcome(page);
        await page.getByRole("heading", { name: "The first sync did not land" }).waitFor();
        assert.match(await page.locator("main").innerText(), /Spotify said no\./);
      },
    },
    {
      name: "unavailable is not mistaken for disabled when status never answers",
      run: async (page: any) => {
        await stubAccount(page, {
          status: () => ({ status: 502, body: { _tag: "UpstreamError", service: "database", message: "Status is down." } }),
        });
        await welcome(page);
        await page.getByRole("heading", { name: "Can't reach stats right now" }).waitFor();
        assert.equal(await page.getByText("Stats are off", { exact: true }).count(), 0);
        assert.equal(await page.getByRole("button", { name: "Try again" }).isVisible(), true);
      },
    },
    {
      name: "welcome panel fits a 390px phone",
      run: async (page: any) => {
        await stubAccount(page, {
          status: () => ({ status: 200, body: noPlays() }),
        });
        await page.setViewportSize({ width: 390, height: 844 });
        await welcome(page);
        await page.getByRole("heading", { name: "Importing your last 50 plays" }).waitFor();
        await assertNoHorizontalOverflow(page, "welcome 390");
      },
    },
    {
      name: "welcome panel fits 320px at 200% text",
      run: async (page: any) => {
        await page.setViewportSize({ width: 320, height: 800 });
        await welcome(page);
        await page.getByRole("heading", { name: "Importing your last 50 plays" }).waitFor();
        await setFontScale(page, 200);
        await assertNoHorizontalOverflow(page, "welcome 320 200%");
      },
    },
  ],
};
