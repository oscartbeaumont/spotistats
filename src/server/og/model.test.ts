import { describe, expect, it } from "vitest";

import {
  artistLine,
  displayNameMaxWidth,
  displayNameSizes,
  estimateWidth,
  fitDisplayName,
  formatHours,
  formatListens,
  initials,
  periodLabel,
  siteCard,
} from "./model";

describe("share card content", () => {
  it("keeps a normal display name at the largest size", () => {
    expect(fitDisplayName("Dana Lopez")).toEqual({
      text: "Dana Lopez",
      fontSize: displayNameSizes[0],
    });
  });

  it("drops to a smaller size when the name is long", () => {
    const name = fitDisplayName("The Very Long Listener Name");

    expect(name.fontSize).toBeLessThan(displayNameSizes[0]);
    expect(name.text).toBe("The Very Long Listener Name");
    expect(estimateWidth(name.text, name.fontSize)).toBeLessThanOrEqual(
      displayNameMaxWidth,
    );
  });

  it("ellipsises a name that cannot fit even at the smallest size", () => {
    const name = fitDisplayName("A".repeat(200));

    expect(name.fontSize).toBe(displayNameSizes.at(-1));
    expect(name.text.endsWith("…")).toBe(true);
    expect(estimateWidth(name.text, name.fontSize)).toBeLessThanOrEqual(
      displayNameMaxWidth,
    );
  });

  it("never leaves a dangling space before the ellipsis", () => {
    const name = fitDisplayName(`${"Dana".repeat(20)} tail`);

    expect(name.text).not.toContain(" …");
  });

  it("builds two initials from the first and last words", () => {
    expect(initials("Dana Lopez")).toBe("DL");
    expect(initials("Low Season")).toBe("LS");
    expect(initials("Prince")).toBe("P");
    expect(initials("  ")).toBe("?");
  });

  it("formats totals like the reference card", () => {
    expect(formatListens(1734)).toBe("1,734");
    expect(formatHours(302_100_000)).toBe("83.9h");
    expect(formatHours(0)).toBe("0.0h");
    expect(periodLabel("30d")).toBe("last 30 days");
    expect(periodLabel("1y")).toBe("last year");
  });

  it("joins at most four artist names", () => {
    expect(
      artistLine([
        { name: "Low Season", listens: 61 },
        { name: "Mira Vale", listens: 53 },
        { name: "Northbound", listens: 45 },
        { name: "Soft Static", listens: 37 },
        { name: "Paper Satellites", listens: 29 },
      ]),
    ).toBe("Low Season · Mira Vale · Northbound · Soft Static");
  });

  it("keeps the site card's copy from the reference frame", () => {
    expect(siteCard.headline.join(" ")).toBe(
      "Keep a full history of your listening.",
    );
    expect(siteCard.tiles.map((tile) => tile.tone)).toEqual([
      "cobalt",
      "coral",
      "lilac",
      "butter",
    ]);
  });
});
