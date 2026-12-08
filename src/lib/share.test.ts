import { describe, expect, it } from "vitest";

import { shareDisplayUrl, shareHref, shareTargets } from "./share";

const url = "https://spotistats.otbeaumont.me/@danalopez";
const title = "Dana Lopez on Spotistats";

describe("shareHref", () => {
  it("encodes the URL and the title into each intent", () => {
    expect(shareHref("x", url, title)).toBe(
      "https://x.com/intent/post?text=Dana%20Lopez%20on%20Spotistats&url=https%3A%2F%2Fspotistats.otbeaumont.me%2F%40danalopez",
    );
    expect(shareHref("facebook", url, title)).toBe(
      "https://www.facebook.com/sharer/sharer.php?u=https%3A%2F%2Fspotistats.otbeaumont.me%2F%40danalopez",
    );
    expect(shareHref("reddit", url, title)).toContain(
      "title=Dana%20Lopez%20on%20Spotistats",
    );
    expect(shareHref("email", url, title)).toMatch(/^mailto:\?subject=/);
    expect(shareHref("email", url, title)).toContain(
      "body=" + encodeURIComponent(url),
    );
  });

  it("keeps a name with punctuation intact", () => {
    const href = shareHref("bluesky", "https://example.test/@a%20b", "A & B");

    expect(href).toContain(encodeURIComponent("A & B https://example.test/@a%20b"));
  });

  it("lists every target once", () => {
    expect(shareTargets.map((target) => target.id)).toEqual([
      "x",
      "bluesky",
      "threads",
      "facebook",
      "reddit",
      "whatsapp",
      "email",
    ]);
  });
});

describe("shareDisplayUrl", () => {
  it("drops the scheme and a trailing slash", () => {
    expect(shareDisplayUrl(url)).toBe("spotistats.otbeaumont.me/@danalopez");
    expect(shareDisplayUrl("https://spotistats.otbeaumont.me/")).toBe(
      "spotistats.otbeaumont.me",
    );
  });
});
