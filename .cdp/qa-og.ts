import assert from "node:assert/strict";

/**
 * The OG and share cards.
 *
 * The cards are images, so the screenshot is the proof: the browser renders
 * the PNG the Worker returned, and the headers are read with the same fetch a
 * crawler would make. The versioned URL comes from the page's own og:image
 * tag, which is exactly what a social crawler follows.
 */

export default {
  title: "QA: OG and share cards",
  baseUrl: "http://127.0.0.1:5325",
  steps: [
    {
      name: "the site card renders at 1200x630 with a short cache",
      note: "The unversioned URL answers with the current card so a crawler that drops the query string still gets an image.",
      run: async (page: any) => {
        const response = await page.goto("/og.png");
        assert.equal(response?.status(), 200);
        assert.equal(response?.headers()["content-type"], "image/png");

        const headers = await page.evaluate(async () => {
          const result = await fetch("/og.png");
          return {
            status: result.status,
            type: result.headers.get("content-type"),
            cache: result.headers.get("cache-control"),
          };
        });

        assert.equal(headers.status, 200);
        assert.equal(headers.type, "image/png");
        assert.match(headers.cache ?? "", /max-age=300/);
        assert.doesNotMatch(headers.cache ?? "", /immutable/);
      },
    },
    {
      name: "og:image names a versioned, year-long card",
      note: "The site card's URL carries a content hash, so the immutable response can be pinned for a year.",
      run: async (page: any) => {
        await page.goto("/login");

        const image = await page
          .locator('meta[property="og:image"]')
          .getAttribute("content");

        assert.ok(image !== null, "the page must publish an og:image");
        assert.match(image, /\/og\.png\?v=[0-9a-f]{8}$/);

        const path = new URL(image).pathname + new URL(image).search;
        const result = await page.evaluate(
          async ({ src }: { src: string }) => {
            const response = await fetch(src);
            const size = await new Promise<{ width: number; height: number }>(
              (resolve, reject) => {
                const picture = new Image();
                picture.onload = () =>
                  resolve({
                    width: picture.naturalWidth,
                    height: picture.naturalHeight,
                  });
                picture.onerror = () => reject(new Error("the card did not load"));
                picture.src = src;
              },
            );

            return {
              status: response.status,
              cache: response.headers.get("cache-control"),
              size,
            };
          },
          { src: path },
        );

        assert.equal(result.status, 200);
        assert.match(result.cache ?? "", /max-age=31536000/);
        assert.match(result.cache ?? "", /immutable/);
        assert.deepEqual(result.size, { width: 1200, height: 630 });
      },
    },
    {
      name: "an unknown profile has no card",
      note: "A private profile and an unknown name are the same 404, so an image URL cannot confirm that a profile exists.",
      run: async (page: any) => {
        const result = await page.evaluate(async () => {
          const response = await fetch("/@nobody-here/og.png");
          return {
            status: response.status,
            cache: response.headers.get("cache-control"),
            body: await response.text(),
          };
        });

        assert.equal(result.status, 404);
        assert.equal(result.cache, "no-store");
        assert.equal(result.body, "Not Found");
      },
    },
    {
      name: "a mutating request cannot render a card",
      run: async (page: any) => {
        const status = await page.evaluate(async () => {
          const response = await fetch("/og.png", { method: "POST" });
          return response.status;
        });

        assert.equal(status, 405);
      },
    },
  ],
};
