import { HydrationScript } from "@solidjs/web";
import type { JSX } from "@solidjs/web";

import {
  publicProfileElementId,
  readPublicProfileSnapshot,
  serializePublicProfile,
} from "./client/profilePage";
import {
  readSessionSnapshot,
  serializeSession,
  sessionElementId,
} from "./client/session";

/**
 * The HTML shell for the app.
 *
 * Start mode renders this on the server and hydrates it on the client. The
 * client entry script is injected into `<head>` automatically, so the shell
 * only lists the site-wide tags and the hydration script.
 */
export default function Document(props: { children?: JSX.Element }) {
  return (
    // `data-page-enter` switches on the staggered section entrance for this
    // document load and is removed by the layout once it has played. It is in
    // the server HTML so the first paint already has the sections at their
    // starting opacity, instead of painting them and then fading them in.
    <html lang="en" data-page-enter>
      <head>
        <meta charset="utf-8" />
        {/* `viewport-fit=cover` is what makes the `env(safe-area-inset-*)`
            values in the layout non-zero; without it the phone's tab bar and
            toast sit under the home indicator. */}
        <meta
          name="viewport"
          content="width=device-width, initial-scale=1, viewport-fit=cover"
        />
        {/* Opt into the OS text-size setting where the browser supports it.
            Every type size is in `rem`, so the whole layout follows. */}
        <meta name="text-scale" content="scale" />
        <meta name="theme-color" content="#F4F1EA" />
        <meta name="color-scheme" content="light" />
        <meta name="application-name" content="Spotistats" />
        <meta name="apple-mobile-web-app-title" content="Spotistats" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="mobile-web-app-capable" content="yes" />
        {/* The app draws to the edges, so it keeps the inset-aware `default`
            status bar rather than `black-translucent`: WebKit has regressed
            the translucent top inset in several iOS 26 releases, and an
            opaque bar is the layout that stays correct either way. */}
        <meta name="apple-mobile-web-app-status-bar-style" content="default" />
        {/* Stats are full of long numbers; iOS must not turn them into phone
            links on a long press. */}
        <meta name="format-detection" content="telephone=no" />
        <meta
          name="google-site-verification"
          content="MTlWOXe7tGo0JJtX_8kPy0dSA6OOP8UasZF2X-L1Y-M"
        />
        <link rel="icon" href="/favicon.ico" sizes="48x48" />
        <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
        <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
        <link rel="manifest" href="/manifest.webmanifest" />
        {/* The machine-readable product summary. Answer engines and agents
            look for this next to robots.txt; see public/llms.txt. */}
        <link
          rel="alternate"
          type="text/plain"
          href="/llms.txt"
          title="llms.txt"
        />
        {/* Album art comes from this CDN on every signed-in page. Warming the
            connection keeps the first cover off the critical path. */}
        <link rel="preconnect" href="https://i.scdn.co" />
        {/* The weights every page renders with, so the first paint is not a
            swap from the fallback. */}
        <link
          rel="preload"
          href="/fonts/schibsted-grotesk-latin-400.woff2"
          as="font"
          type="font/woff2"
          crossorigin=""
        />
        <link
          rel="preload"
          href="/fonts/schibsted-grotesk-latin-600.woff2"
          as="font"
          type="font/woff2"
          crossorigin=""
        />
        <link
          rel="preload"
          href="/fonts/schibsted-grotesk-latin-700.woff2"
          as="font"
          type="font/woff2"
          crossorigin=""
        />
        {/* The session the middleware resolved for this request. The browser
            adopts it before the first render, so `/` does not swap between the
            landing page and the overview after hydration. */}
        <script
          id={sessionElementId}
          type="application/json"
          innerHTML={serializeSession(readSessionSnapshot())}
        />
        {/* A public profile is server-rendered, so the same view has to reach
            the browser for hydration. Empty on every other page. */}
        <script
          id={publicProfileElementId}
          type="application/json"
          innerHTML={serializePublicProfile(readPublicProfileSnapshot())}
        />
        {/* Must run before the async client entry, which start mode injects here. */}
        <HydrationScript />
      </head>
      <body>
        <noscript>
          <main class="min-h-screen bg-paper p-8 text-ink md:p-16">
            <section class="max-w-xl rounded-tile bg-surface p-6">
              <p class="mb-3 font-mono text-mono-data uppercase text-mute">
                JavaScript required
              </p>
              <p class="mb-4 text-h2 tracking-[-0.035em]">
                Spotistats needs JavaScript
              </p>
              <p class="text-body text-mute">
                Spotistats loads your listening history with JavaScript. Enable
                JavaScript, then refresh the page.
              </p>
            </section>
          </main>
        </noscript>
        {props.children}
      </body>
    </html>
  );
}
