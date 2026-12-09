import { describe, expect, it } from "vitest";

import { createPreviewInsights } from "./previewInsights";
import {
  authStartPath,
  ctaLabel,
  enabledServices,
  formatCount,
  formatHours,
  formatPlaybackTime,
  landingServiceOrder,
  landingServices,
  needsServicePicker,
  percentChange,
  sampleHeadline,
  serviceDescriptions,
  servicesSummary,
  signInChoices,
} from "./landing";

const config = (enabled: readonly string[]) => ({
  services: Object.fromEntries(
    landingServiceOrder.map((id) => [id, { enabled: enabled.includes(id) }]),
  ) as Record<(typeof landingServiceOrder)[number], { enabled: boolean }>,
});

describe("landing services", () => {
  it("lists every service in contract order, with a description for each", () => {
    const services = landingServices([]);

    expect(services.map((service) => service.id)).toEqual(landingServiceOrder);
    expect(services.map((service) => service.name)).toEqual([
      "Spotify",
      "Apple Music",
      "YouTube Music",
      "Last.fm",
      "SoundCloud",
    ]);

    for (const id of landingServiceOrder) {
      expect(serviceDescriptions[id].length).toBeGreaterThan(0);
    }
  });

  it("marks only the enabled services Available", () => {
    const services = landingServices(["spotify", "lastfm"]);

    expect(
      services.filter((service) => service.enabled).map((service) => service.id),
    ).toEqual(["spotify", "lastfm"]);
    expect(services.find((service) => service.id === "apple-music")?.enabled).toBe(
      false,
    );
  });

  it("keeps the config's order rather than its key order", () => {
    expect(enabledServices(config(["soundcloud", "spotify"]))).toEqual([
      "spotify",
      "soundcloud",
    ]);
  });

  it("ignores a service the config is missing", () => {
    const partial = {
      services: {
        spotify: { enabled: true },
      } as Record<(typeof landingServiceOrder)[number], { enabled: boolean }>,
    };

    expect(enabledServices(partial)).toEqual(["spotify"]);
  });

  it("offers only the live services to sign in with, in contract order", () => {
    expect(signInChoices(["lastfm", "spotify"]).map((service) => service.id)).toEqual([
      "spotify",
      "lastfm",
    ]);
  });

  it("offers nothing when every service flag is off", () => {
    expect(signInChoices([])).toEqual([]);
  });
});

describe("the primary action", () => {
  it("names Spotify when it is the only live service", () => {
    expect(ctaLabel(["spotify"])).toBe("Connect Spotify");
    expect(needsServicePicker(["spotify"])).toBe(false);
  });

  it("asks the visitor to get started when there is a choice", () => {
    expect(ctaLabel(["spotify", "apple-music"])).toBe("Get started");
    expect(needsServicePicker(["spotify", "apple-music"])).toBe(true);
  });

  it("does not name Spotify when a different service is the only one live", () => {
    expect(ctaLabel(["apple-music"])).toBe("Get started");
  });

  it("still offers a path when every service is off", () => {
    expect(ctaLabel([])).toBe("Get started");
    expect(needsServicePicker([])).toBe(false);
  });
});

describe("OAuth start path", () => {
  it("asks for sign-in with read access and the browser timezone", () => {
    const path = authStartPath("apple-music", "Europe/London");
    const url = new URL(path, "https://example.test");

    expect(url.pathname).toBe("/api/auth/apple-music/start");
    expect(url.searchParams.get("intent")).toBe("signin");
    expect(url.searchParams.get("access")).toBe("read");
    expect(url.searchParams.get("return")).toBe("/overview");
    expect(url.searchParams.get("tz")).toBe("Europe/London");
  });

  it("encodes a timezone with a slash and a nested return path", () => {
    const path = authStartPath("spotify", "America/Argentina/Buenos_Aires", "/top/tracks");
    const url = new URL(path, "https://example.test");

    expect(path).toContain("tz=America%2FArgentina%2FBuenos_Aires");
    expect(url.searchParams.get("return")).toBe("/top/tracks");
  });
});

describe("service summary", () => {
  it("names Spotify alone", () => {
    expect(servicesSummary(["spotify"])).toBe(
      "Spotify works now. More services are planned.",
    );
  });

  it("counts a longer list", () => {
    expect(servicesSummary(["spotify", "apple-music"])).toBe(
      "2 services work now. More are planned.",
    );
  });

  it("stays sensible when everything is behind a flag", () => {
    expect(servicesSummary([])).toBe("No services are available right now.");
  });
});

describe("formatting", () => {
  it("groups counts", () => {
    expect(formatCount(4812)).toBe("4,812");
    expect(formatCount(-2)).toBe("0");
  });

  it("keeps one decimal of hours", () => {
    expect(formatHours(1_087_440_000)).toBe("302.1h");
    expect(formatHours(0)).toBe("0.0h");
  });

  it("writes a playback time", () => {
    expect(formatPlaybackTime(72_000)).toBe("1:12");
    expect(formatPlaybackTime(228_000)).toBe("3:48");
    expect(formatPlaybackTime(0)).toBe("0:00");
  });
});

describe("percentChange", () => {
  it("writes an increase with a plus", () => {
    expect(percentChange(112.4, 100)).toEqual({ value: "+12.4%", direction: "up" });
  });

  it("uses the typographic minus for a decrease", () => {
    expect(percentChange(97, 100)).toEqual({ value: "−3.0%", direction: "down" });
  });

  it("is flat without a previous period", () => {
    expect(percentChange(10, 0)).toEqual({ value: "—", direction: "flat" });
  });

  it("is flat when nothing changed", () => {
    expect(percentChange(10, 10)).toEqual({ value: "0.0%", direction: "flat" });
  });
});

describe("sample overview", () => {
  it("summarises the preview fixture without inventing numbers", () => {
    const insights = createPreviewInsights(0);

    expect(sampleHeadline(insights)).toBe(
      "4,812 plays, 437 artists, one year of listening.",
    );
  });
});
