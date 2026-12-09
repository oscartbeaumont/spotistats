import { describe, expect, it } from "vitest";

import { serviceLabel, serviceLabels } from "./services";

describe("serviceLabel", () => {
  it("names every service the contract allows", () => {
    expect(Object.keys(serviceLabels)).toHaveLength(5);
    expect(serviceLabel("spotify")).toBe("Spotify");
    expect(serviceLabel("apple-music")).toBe("Apple Music");
    expect(serviceLabel("youtube-music")).toBe("YouTube Music");
    expect(serviceLabel("lastfm")).toBe("Last.fm");
    expect(serviceLabel("soundcloud")).toBe("SoundCloud");
  });
});
