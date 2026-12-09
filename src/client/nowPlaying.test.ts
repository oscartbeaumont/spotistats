import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchNowPlaying } from "./nowPlaying";

const card = {
  service: "spotify",
  title: "Neon Hours",
  artists: ["Low Season"],
  imageUrl: null,
  progressMs: 72_000,
  durationMs: 228_000,
  isPlaying: true,
} as const;

const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchNowPlaying", () => {
  it("returns the decoded card for a successful answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer(card)),
    );

    expect(await fetchNowPlaying()).toEqual({ ok: true, info: card });
  });

  it("reports a genuine null body as nothing playing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer(null)),
    );

    expect(await fetchNowPlaying()).toEqual({ ok: true, info: null });
  });

  it("reports a non-2xx answer as a failure, not as nothing playing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer({ error: "upstream" }, 502)),
    );

    expect(await fetchNowPlaying()).toEqual({ ok: false });
  });

  it("reports a dropped request as a failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Load failed");
      }),
    );

    expect(await fetchNowPlaying()).toEqual({ ok: false });
  });

  it("reports an unreadable body as nothing playing rather than inventing one", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ title: "missing fields" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    expect(await fetchNowPlaying()).toEqual({ ok: true, info: null });
  });
});
