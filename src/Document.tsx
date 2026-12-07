import { HydrationScript } from "@solidjs/web";
import type { JSX } from "@solidjs/web";

/**
 * The HTML shell for the app.
 *
 * Start mode renders this on the server and hydrates it on the client. The
 * client entry script is injected into `<head>` automatically, so the shell
 * only lists the site-wide tags and the hydration script.
 */
export default function Document(props: { children?: JSX.Element }) {
  return (
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="theme-color" content="#1DB954" />
        <meta name="color-scheme" content="light" />
        <meta name="application-name" content="Spotistats" />
        <meta name="apple-mobile-web-app-title" content="Spotistats" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta
          name="google-site-verification"
          content="MTlWOXe7tGo0JJtX_8kPy0dSA6OOP8UasZF2X-L1Y-M"
        />
        <link rel="icon" href="/favicon.ico?v=2" />
        <link rel="apple-touch-icon" href="/assets/logo-256.png" />
        <link rel="manifest" href="/manifest.webmanifest" />
        <link rel="preconnect" href="https://api.spotify.com" />
        <link rel="dns-prefetch" href="https://api.spotify.com" />
        {/* Must run before the async client entry, which start mode injects here. */}
        <HydrationScript />
      </head>
      <body>
        <noscript>
          <main class="min-h-screen bg-[var(--paper)] p-8 text-[var(--ink)] md:p-16">
            <section class="card shadow-hard max-w-xl p-6">
              <div class="eyebrow mb-3">JavaScript required</div>
              <p class="mb-4 text-4xl font-black uppercase tracking-tighter">
                Spotistats needs JavaScript
              </p>
              <p class="prose">
                This app connects to Spotify in your browser and uses
                JavaScript to load your music data. Enable JavaScript, then
                refresh the page.
              </p>
            </section>
          </main>
        </noscript>
        {props.children}
      </body>
    </html>
  );
}
