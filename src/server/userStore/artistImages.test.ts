import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { artistImages, rememberArtistImages } from "./artistImages";
import { openStore, type TestStore } from "./testSql";

let store: TestStore;

beforeEach(() => {
  store = openStore();
});

afterEach(() => store.close());

const addSource = (options: {
  readonly name: string;
  readonly service: string;
  readonly externalId: string;
  readonly imageUrl?: string | null;
}): void => {
  store.sql.exec(
    "insert into artist_sources (name, service, external_id, image_url) values (?, ?, ?, ?)",
    options.name,
    options.service,
    options.externalId,
    options.imageUrl ?? null,
  );
};

const imageOf = (name: string, service = "spotify"): string | null =>
  store.sql.exec<{ imageUrl: string | null }>(
    "select image_url as imageUrl from artist_sources where service = ? and external_id = ?",
    service,
    name,
  )[0]?.imageUrl ?? null;

const countSources = (): number =>
  store.sql.exec<{ count: number }>("select count(*) as count from artist_sources")[0]
    ?.count ?? 0;

describe("artistImages", () => {
  it("matches names case and whitespace insensitively", () => {
    addSource({
      name: "  Artist A ",
      service: "spotify",
      externalId: "sp-a",
      imageUrl: "https://i.scdn.co/image/a.jpg",
    });
    addSource({ name: "Artist A", service: "soundcloud", externalId: "sc-a" });
    addSource({
      name: "Artist B",
      service: "apple-music",
      externalId: "am-b",
      imageUrl: "https://is1-ssl.mzstatic.com/b.jpg",
    });

    const rows = artistImages(store.sql, ["artist a", "  ARTIST B  "]);

    expect(rows).toEqual(
      expect.arrayContaining([
        {
          name: "  Artist A ",
          service: "spotify",
          externalId: "sp-a",
          imageUrl: "https://i.scdn.co/image/a.jpg",
        },
        {
          name: "Artist A",
          service: "soundcloud",
          externalId: "sc-a",
          imageUrl: null,
        },
        {
          name: "Artist B",
          service: "apple-music",
          externalId: "am-b",
          imageUrl: "https://is1-ssl.mzstatic.com/b.jpg",
        },
      ]),
    );
    expect(rows).toHaveLength(3);
  });

  it("keeps a row with only a provider id and drops unusable ones", () => {
    addSource({ name: "Artist A", service: "spotify", externalId: "sp-a" });
    // An unsafe scheme is not a portrait, but the id is still a useful ref.
    addSource({
      name: "Artist A",
      service: "lastfm",
      externalId: "lf-a",
      imageUrl: "javascript:alert(1)",
    });
    // An unknown service cannot be used or written back.
    addSource({
      name: "Artist A",
      service: "mystery",
      externalId: "x-a",
      imageUrl: "https://example.com/a.jpg",
    });

    const rows = artistImages(store.sql, ["Artist A"]);

    expect(rows).toEqual([
      {
        name: "Artist A",
        service: "spotify",
        externalId: "sp-a",
        imageUrl: null,
      },
      {
        name: "Artist A",
        service: "lastfm",
        externalId: "lf-a",
        imageUrl: null,
      },
    ]);
  });

  it("bounds and de-duplicates the requested names", () => {
    const names = Array.from({ length: 60 }, (_, index) => `Artist ${index}`);

    for (const [index, name] of names.entries()) {
      addSource({
        name,
        service: "spotify",
        externalId: `sp-${index}`,
        imageUrl: `https://img.test/${index}.jpg`,
      });
    }
    addSource({
      name: "x".repeat(201),
      service: "spotify",
      externalId: "too-long",
      imageUrl: "https://img.test/long.jpg",
    });

    const rows = artistImages(store.sql, [
      ...names,
      names[0] ?? "",
      "   ",
      "x".repeat(201),
    ]);

    // At most 50 names, each counted once, and the over-long name is ignored.
    expect(rows).toHaveLength(50);
    expect(rows[0]?.externalId).toBe("sp-0");
    expect(rows.at(-1)?.externalId).toBe("sp-49");
  });

  it("returns nothing for an empty list without touching the table", () => {
    addSource({ name: "Artist A", service: "spotify", externalId: "sp-a" });

    expect(artistImages(store.sql, ["  ", ""])).toEqual([]);
  });
});

describe("rememberArtistImages", () => {
  it("fills only a missing portrait on an existing row", () => {
    addSource({ name: "Artist A", service: "spotify", externalId: "sp-a" });
    addSource({
      name: "Artist A",
      service: "spotify",
      externalId: "sp-b",
      imageUrl: "https://img.test/old.jpg",
    });
    addSource({ name: "Artist A", service: "soundcloud", externalId: "sc-a" });

    rememberArtistImages(store.sql, [
      {
        service: "spotify",
        externalId: "sp-a",
        imageUrl: "https://img.test/new.jpg",
      },
      {
        service: "spotify",
        externalId: "sp-b",
        imageUrl: "https://img.test/replaced.jpg",
      },
      {
        service: "spotify",
        externalId: "sp-missing",
        imageUrl: "https://img.test/missing.jpg",
      },
      {
        service: "soundcloud",
        externalId: "sc-a",
        imageUrl: "javascript:alert(1)",
      },
    ]);

    expect(imageOf("sp-a")).toBe("https://img.test/new.jpg");
    // A stored portrait is preferred and never replaced.
    expect(imageOf("sp-b")).toBe("https://img.test/old.jpg");
    // An unsafe URL is not written, and nothing is inserted for an unknown id.
    expect(imageOf("sc-a")).toBeNull();
    expect(countSources()).toBe(3);
  });

  it("caps the number of updates", () => {
    for (let index = 0; index < 60; index += 1) {
      addSource({
        name: `Artist ${index}`,
        service: "spotify",
        externalId: `sp-${index}`,
      });
    }

    rememberArtistImages(
      store.sql,
      Array.from({ length: 60 }, (_, index) => ({
        service: "spotify" as const,
        externalId: `sp-${index}`,
        imageUrl: `https://img.test/${index}.jpg`,
      })),
    );

    const filled = store.sql.exec<{ count: number }>(
      "select count(*) as count from artist_sources where image_url is not null",
    )[0]?.count;

    expect(filled).toBe(50);
  });

  it("treats a duplicate service and id once", () => {
    addSource({ name: "Artist A", service: "spotify", externalId: "sp-a" });

    rememberArtistImages(store.sql, [
      {
        service: "spotify",
        externalId: "sp-a",
        imageUrl: "https://img.test/first.jpg",
      },
      {
        service: "spotify",
        externalId: "sp-a",
        imageUrl: "https://img.test/second.jpg",
      },
    ]);

    expect(imageOf("sp-a")).toBe("https://img.test/first.jpg");
  });
});
