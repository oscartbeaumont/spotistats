import assert from "node:assert/strict";

import { signIn } from "./fixtures.ts";

/**
 * QA: search and answer-engine metadata.
 *
 * Checks what a crawler receives before any JavaScript runs: the server-rendered
 * head, the JSON-LD graph, the crawler files, and the visible FAQ that the
 * FAQPage node claims. A public profile is checked too, because it is the one
 * page whose tags come from the database.
 */

interface Head {
  readonly title: string;
  readonly description: string | null;
  readonly canonical: string | null;
  readonly robots: string | null;
  readonly ogTitle: string | null;
  readonly ogDescription: string | null;
  readonly ogImage: string | null;
  readonly ogType: string | null;
  readonly twitterCard: string | null;
  readonly h1Count: number;
  readonly faqQuestions: readonly string[];
  readonly graph: readonly string[];
}

const readHead = (page: any): Promise<Head> =>
  page.evaluate(() => {
    const content = (selector: string) =>
      document.querySelector(selector)?.getAttribute("content") ?? null;
    const href = (selector: string) =>
      document.querySelector(selector)?.getAttribute("href") ?? null;
    const graph = [...document.querySelectorAll('script[type="application/ld+json"]')]
      .flatMap((node) => {
        try {
          const parsed = JSON.parse(node.textContent ?? "{}") as {
            readonly "@graph"?: ReadonlyArray<{ readonly "@type"?: string }>;
          };

          return parsed["@graph"] ?? [];
        } catch {
          return [];
        }
      })
      .map((node) => node["@type"] ?? "unknown");
    const faqQuestions = [
      ...document.querySelectorAll<HTMLScriptElement>('script[type="application/ld+json"]'),
    ].flatMap((node) => {
      try {
        const parsed = JSON.parse(node.textContent ?? "{}");
        const faq = (parsed["@graph"] ?? []).find(
          (entry: { readonly "@type"?: string }) => entry["@type"] === "FAQPage",
        );

        return (faq?.mainEntity ?? []).map(
          (item: { readonly name?: string }) => item.name ?? "",
        );
      } catch {
        return [];
      }
    });

    return {
      title: document.title,
      description: content('meta[name="description"]'),
      canonical: href('link[rel="canonical"]'),
      robots: content('meta[name="robots"]'),
      ogTitle: content('meta[property="og:title"]'),
      ogDescription: content('meta[property="og:description"]'),
      ogImage: content('meta[property="og:image"]'),
      ogType: content('meta[property="og:type"]'),
      twitterCard: content('meta[name="twitter:card"]'),
      h1Count: document.querySelectorAll("h1").length,
      faqQuestions,
      graph,
    };
  });

const origin = "https://spotistats.otbeaumont.me";
const publicPages = ["/", "/signin", "/privacy", "/security", "/terms"];

export default {
  title: "QA: SEO, structured data and answer-engine discoverability",
  baseUrl: "http://127.0.0.1:5610",
  steps: [
    {
      name: "every public page has a unique title, full cards and one h1",
      run: async (page: any) => {
        const heads = new Map<string, Head>();

        for (const path of publicPages) {
          const response = await page.goto(path);

          assert.equal(response?.status(), 200, path);
          const head = await readHead(page);

          heads.set(path, head);
          assert.ok(head.title.length > 10, `${path} title`);
          assert.ok((head.description?.length ?? 0) > 60, `${path} description`);
          assert.equal(head.canonical, `${origin}${path === "/" ? "/" : path}`, path);
          assert.match(head.robots ?? "", /^index, follow/, path);
          assert.equal(head.ogTitle, head.title, path);
          assert.equal(head.ogDescription, head.description, path);
          assert.match(head.ogImage ?? "", new RegExp(`^${origin}/og\\.png\\?v=`), path);
          assert.equal(head.ogType, "website", path);
          assert.equal(head.twitterCard, "summary_large_image", path);
          assert.equal(head.h1Count, 1, path);

          for (const type of ["Organization", "WebSite", "WebApplication"]) {
            assert.ok(head.graph.includes(type), `${path} ${type}`);
          }

          if (path === "/") {
            assert.ok(head.graph.includes("FAQPage"), "the landing FAQ");
          } else {
            assert.ok(!head.graph.includes("FAQPage"), `${path} has no visible FAQ`);
            assert.ok(head.graph.includes("BreadcrumbList"), `${path} breadcrumb`);
          }
        }

        const titles = [...heads.values()].map((head) => head.title);
        const descriptions = [...heads.values()].map((head) => head.description);

        assert.equal(new Set(titles).size, publicPages.length);
        assert.equal(new Set(descriptions).size, publicPages.length);
      },
    },
    {
      name: "the FAQ structured data matches the visible questions",
      run: async (page: any) => {
        await page.goto("/");

        const head = await readHead(page);
        const visible = await page.evaluate(() =>
          [...document.querySelectorAll("#faq h3")].map((node) => node.textContent ?? ""),
        );

        assert.ok(visible.length > 0, "the FAQ section must be visible");
        assert.deepEqual([...head.faqQuestions].sort(), [...visible].sort());
      },
    },
    {
      name: "the 404 is a noindex page with its own copy",
      run: async (page: any) => {
        const response = await page.goto("/no-such-page");

        assert.equal(response?.status(), 404);
        const head = await readHead(page);

        assert.match(head.title, /not found/i);
        assert.match(head.robots ?? "", /^noindex/);
        assert.equal(head.canonical, `${origin}/`);
        assert.deepEqual(head.graph, []);
        assert.equal(head.h1Count, 1);
      },
    },
    {
      name: "robots.txt, the sitemap and llms.txt are complete",
      run: async (page: any) => {
        const robots = await page.evaluate(() =>
          fetch("/robots.txt").then(async (response) => ({
            status: response.status,
            body: await response.text(),
          })),
        );
        const sitemap = await page.evaluate(() =>
          fetch("/sitemap.xml").then(async (response) => ({
            status: response.status,
            type: response.headers.get("content-type"),
            body: await response.text(),
          })),
        );
        const llms = await page.evaluate(() =>
          fetch("/llms.txt").then(async (response) => ({
            status: response.status,
            body: await response.text(),
          })),
        );

        assert.equal(robots.status, 200);
        assert.match(robots.body, new RegExp(`Sitemap: ${origin}/sitemap.xml`));

        for (const bot of ["GPTBot", "ClaudeBot", "PerplexityBot", "Google-Extended", "CCBot"]) {
          assert.match(robots.body, new RegExp(`User-agent: ${bot}`));
        }

        assert.equal(sitemap.status, 200);
        assert.match(sitemap.type ?? "", /application\/xml/);

        for (const path of publicPages) {
          assert.match(sitemap.body, new RegExp(`<loc>${origin}${path}</loc>`));
        }

        assert.equal(llms.status, 200);
        assert.match(llms.body, /^# Spotistats/);
        assert.match(llms.body, /coming soon/i);
      },
    },
    {
      name: "a public profile publishes ProfilePage and its own card",
      run: async (page: any) => {
        const name = await signIn(page, { publicProfile: "seo_profile" });

        assert.ok(name !== null, "the dev sign-in should seed a profile");

        const response = await page.goto(`/@${name}`);

        assert.equal(response?.status(), 200);
        const head = await readHead(page);

        assert.equal(head.ogType, "profile");
        assert.match(head.title, new RegExp(`\\(@${name}\\)`));
        assert.match(head.canonical ?? "", new RegExp(`/@${name}$`));
        assert.ok(head.graph.includes("ProfilePage"));
        assert.ok(head.graph.includes("BreadcrumbList"));
        assert.ok(!head.graph.includes("FAQPage"));
      },
    },
  ],
};