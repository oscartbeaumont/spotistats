import { describe, expect, it } from "vitest";

import {
  openInQuery,
  openInTargets,
  serviceSearchUrl,
  singleOpenInUrl,
} from "./openIn";

describe("openInQuery", () => {
  it("combines a track's title and artists", () => {
    expect(
      openInQuery({
        kind: "track",
        name: "  Neon Skyline ",
        artistNames: "Aurora Vale, Kite Theory",
      }),
    ).toBe("Neon Skyline Aurora Vale, Kite Theory");
  });

  it("uses just the name for an artist", () => {
    expect(openInQuery({ kind: "artist", name: " Aurora Vale " })).toBe(
      "Aurora Vale",
    );
  });

  it("drops a missing artist list", () => {
    expect(openInQuery({ kind: "track", name: "Static", artistNames: null })).toBe(
      "Static",
    );
  });
});

describe("serviceSearchUrl", () => {
  it("uses each provider's search endpoint and encodes the query", () => {
    const query = "Neon Skyline & Kite";

    expect(serviceSearchUrl("spotify", query)).toBe(
      "https://open.spotify.com/search/Neon%20Skyline%20%26%20Kite",
    );
    expect(serviceSearchUrl("apple-music", query)).toBe(
      "https://music.apple.com/search?term=Neon%20Skyline%20%26%20Kite",
    );
    expect(serviceSearchUrl("youtube-music", query)).toBe(
      "https://music.youtube.com/search?q=Neon%20Skyline%20%26%20Kite",
    );
    expect(serviceSearchUrl("lastfm", query)).toBe(
      "https://www.last.fm/search?q=Neon%20Skyline%20%26%20Kite",
    );
    expect(serviceSearchUrl("soundcloud", query)).toBe(
      "https://soundcloud.com/search?q=Neon%20Skyline%20%26%20Kite",
    );
  });

  it("has nothing to search for an empty query", () => {
    expect(serviceSearchUrl("spotify", "   ")).toBeUndefined();
  });
});

describe("openInTargets", () => {
  const track = {
    kind: "track" as const,
    name: "Neon Skyline",
    artistNames: "Aurora Vale",
    service: "spotify" as const,
    externalUrl: "https://open.spotify.com/track/abc",
  };

  it("uses the stored result URL for the provider it belongs to", () => {
    expect(openInTargets(track, ["spotify"])).toEqual([
      {
        service: "spotify",
        url: "https://open.spotify.com/track/abc",
      },
    ]);
  });

  it("prefers a stored direct link for the connected provider", () => {
    expect(
      openInTargets(
        {
          kind: "artist",
          name: "Aurora Vale",
          links: [
            {
              service: "spotify",
              url: "https://open.spotify.com/artist/abc",
            },
          ],
        },
        ["spotify", "apple-music"],
      ),
    ).toEqual([
      {
        service: "spotify",
        url: "https://open.spotify.com/artist/abc",
      },
      {
        service: "apple-music",
        url: "https://music.apple.com/search?term=Aurora%20Vale",
      },
    ]);
  });

  it("ignores an unsafe direct link and falls back to searching", () => {
    expect(
      openInTargets(
        {
          kind: "artist",
          name: "Aurora Vale",
          links: [
            { service: "spotify", url: "javascript:alert(1)" },
          ],
        },
        ["spotify"],
      ),
    ).toEqual([
      {
        service: "spotify",
        url: "https://open.spotify.com/search/Aurora%20Vale",
      },
    ]);
  });

  it("prefers stored track pages over externalUrl and search", () => {
    expect(
      openInTargets(
        {
          ...track,
          links: [
            {
              service: "apple-music",
              url: "https://music.apple.com/song/am1",
            },
            {
              service: "spotify",
              url: "https://open.spotify.com/track/stored",
            },
          ],
        },
        ["apple-music", "spotify", "soundcloud"],
      ),
    ).toEqual([
      // A stored page beats both the row's own externalUrl and a search.
      { service: "spotify", url: "https://open.spotify.com/track/stored" },
      { service: "apple-music", url: "https://music.apple.com/song/am1" },
      // SoundCloud was never seen for this track, so it still searches.
      {
        service: "soundcloud",
        url: "https://soundcloud.com/search?q=Neon%20Skyline%20Aurora%20Vale",
      },
    ]);
  });

  it("ignores an unsafe stored track page and falls back to a search", () => {
    expect(
      openInTargets(
        {
          ...track,
          links: [{ service: "apple-music", url: "javascript:alert(1)" }],
        },
        ["apple-music"],
      ),
    ).toEqual([
      {
        service: "apple-music",
        url: "https://music.apple.com/search?term=Neon%20Skyline%20Aurora%20Vale",
      },
    ]);
  });

  it("falls back to a search for every other provider", () => {
    expect(openInTargets(track, ["spotify", "apple-music"])).toEqual([
      { service: "spotify", url: "https://open.spotify.com/track/abc" },
      {
        service: "apple-music",
        url: "https://music.apple.com/search?term=Neon%20Skyline%20Aurora%20Vale",
      },
    ]);
  });

  it("ignores a stored URL that belongs to a different service", () => {
    expect(
      openInTargets(
        { ...track, service: "soundcloud" },
        ["spotify"],
      ),
    ).toEqual([
      {
        service: "spotify",
        url: "https://open.spotify.com/search/Neon%20Skyline%20Aurora%20Vale",
      },
    ]);
  });

  it("only accepts safe http(s) stored links", () => {
    expect(
      openInTargets(
        { ...track, externalUrl: "javascript:alert(1)" },
        ["spotify"],
      ),
    ).toEqual([
      {
        service: "spotify",
        url: "https://open.spotify.com/search/Neon%20Skyline%20Aurora%20Vale",
      },
    ]);
  });

  it("keeps the app's service order and drops duplicates", () => {
    expect(
      openInTargets(track, [
        "soundcloud",
        "spotify",
        "lastfm",
        "spotify",
      ]).map((target) => target.service),
    ).toEqual(["spotify", "lastfm", "soundcloud"]);
  });

  it("has no targets without a connected service", () => {
    expect(openInTargets(track, [])).toEqual([]);
  });
});

describe("singleOpenInUrl", () => {
  const artist = { kind: "artist" as const, name: "Aurora Vale" };

  it("gives the one connected provider's URL", () => {
    expect(singleOpenInUrl(artist, ["apple-music"])).toBe(
      "https://music.apple.com/search?term=Aurora%20Vale",
    );
  });

  it("gives nothing when a menu is needed or nothing is connected", () => {
    expect(singleOpenInUrl(artist, ["spotify", "lastfm"])).toBeUndefined();
    expect(singleOpenInUrl(artist, [])).toBeUndefined();
  });
});
