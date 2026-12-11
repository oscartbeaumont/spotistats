import { describe, expect, it } from "vitest";

import { ogFonts } from "./fonts";
import type { UserCard } from "./model";
import { cardHeight, cardWidth, logoLockup, renderPng, siteCardNode, userCardNode } from "./render";

const pngSize = (png: Uint8Array) => {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);

  return {
    width: view.getUint32(16),
    height: view.getUint32(20),
  };
};

const card: UserCard = {
  displayName: "Dana Lopez",
  avatarUrl: null,
  username: "danalopez",
  period: "30d",
  totals: { listens: 1734, listeningMs: 302_100_000, artists: 96, streak: 12 },
  topArtists: [
    { name: "Low Season", listens: 61 },
    { name: "Mira Vale", listens: 53 },
    { name: "Northbound", listens: 45 },
    { name: "Soft Static", listens: 37 },
    { name: "Paper Satellites", listens: 29 },
  ],
};

describe("share card renderer", () => {
  it("bundles the three card fonts as real TTF bytes", () => {
    const fonts = ogFonts();

    expect(fonts.map((font) => [font.name, font.weight])).toEqual([
      ["Schibsted Grotesk", 400],
      ["Schibsted Grotesk", 700],
      ["JetBrains Mono", 500],
    ]);

    for (const font of fonts) {
      expect(font.data.byteLength).toBeGreaterThan(10_000);
    }
  });

  it("draws the logo as an SVG glyph with a live wordmark", () => {
    const lockup = logoLockup(46);
    const children = lockup.props.children as readonly {
      readonly type: string;
      readonly props: { readonly children?: unknown };
    }[];
    const tile = children[0];

    expect(tile?.type).toBe("div");
    expect(JSON.stringify(lockup)).toContain("Spotistats");
    expect(JSON.stringify(lockup)).toContain('"type":"svg"');
    expect(JSON.stringify(lockup)).toContain("#2F4BFF");
  });

  it("renders the site card at 1200x630", async () => {
    const png = await renderPng(siteCardNode("spotistats.test"));

    expect(png.byteLength).toBeGreaterThan(2_000);
    expect(Array.from(png.slice(0, 8))).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ]);
    expect(pngSize(png)).toEqual({ width: cardWidth, height: cardHeight });
  }, 30_000);

  it("draws the chosen avatar when one is supplied", async () => {
    // A 1x1 PNG is enough to prove the image path renders, without a fixture
    // file or a network fetch.
    const png = await renderPng(
      userCardNode({
        ...card,
        avatarUrl:
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      }),
    );

    expect(png.byteLength).toBeGreaterThan(2_000);
    expect(pngSize(png)).toEqual({ width: cardWidth, height: cardHeight });
  }, 30_000);

  it("renders a user card with a long name inside the same canvas", async () => {
    const png = await renderPng(
      userCardNode({
        ...card,
        displayName: "The Very Long Listener Name That Will Not Fit",
      }),
    );

    expect(png.byteLength).toBeGreaterThan(2_000);
    expect(pngSize(png)).toEqual({ width: cardWidth, height: cardHeight });
  }, 30_000);
});
