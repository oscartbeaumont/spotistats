<h1 align="center">Spotistats</h1>
<p align="center">
    <img width="298" height="92" src="docs/redesign/design/logo/logo-lockup@2x.png" alt="Spotistats"></img>
</p>
<p align="center">
    Spotistats is a tool designed to analyse and backup your music on Spotify!
    <br />
    <a target="_blank" href="https://spotistats.otbeaumont.me">https://spotistats.otbeaumont.me</a>
</p>

Previously [https://spotistats.js.org].

# Stack

- [SolidJS 2](https://www.solidjs.com) with [`@solidjs/router`](https://docs.solidjs.com/solid-router) for the browser app.
- [`@solidjs/vite-plugin`](https://www.npmjs.com/package/@solidjs/vite-plugin) start mode for the entries, the document shell and server rendering. SolidStart is no longer used.
- [Effect 4](https://effect.website) for the worker. The API contract (`src/api`) is shared by both sides.
- [Vite](https://vite.dev) with the [Cloudflare Vite plugin](https://developers.cloudflare.com/workers/vite-plugin/) for building and local development.
- [Cloudflare CLI (`cf`)](https://developers.cloudflare.com/cf/) with [`cloudflare.config.ts`](https://developers.cloudflare.com/cf/projects/cloudflare-config/) for dev, build and deploy.
- [TailwindCSS](https://tailwindcss.com) for styling.
- [Cloudflare Workers](https://workers.cloudflare.com) for hosting, with D1, Queues and Cron Triggers.

# How it is put together

Start mode generates the client entry and the server entry from `src/App.tsx`
and `src/Document.tsx`. There is no `index.html` and no mount file. The browser
app talks to the worker only through the typed API in `src/api`.

The Spotify session lives in `localStorage`, so the server cannot read it. The
server renders the sign-in page; the client loads the session after hydration
and renders the matching view. This keeps server output and client hydration in
step.

```
src/
  App.tsx     App root: head tags and the router.
  Document.tsx HTML shell: site-wide head tags and the hydration script.
  api/        Shared API contract (Effect Schema + HttpApi). Imported by both sides.
  server/     Worker: Effect services, HttpApi handlers, D1, OAuth, queue and cron.
  client/     Browser data access: API client, Spotify client, auth and storage.
  pages/      Route components, loaded on demand with `lazy`.
  layout/     Shared page chrome.
```

The worker entry is `src/server/index.ts`. It imports the start-mode SSR handler
from `virtual:solid-ssr-handler`, so `src/server/middleware.ts` serves `/api/*`
and the stats OAuth routes inside the request scope. The worker adds the queue
consumer and the cron trigger, which the generated handler alone cannot carry.

The worker has two jobs:

1. It serves `/api/*` from an Effect `HttpApi` that is implemented with
   `HttpApiBuilder`. Every failure is a declared error type, so the browser
   receives the same error types the server produces.
2. It runs the listening-stats OAuth flow and the sync queue. Because the sync
   needs a refresh token, the client secret and the token stay on the worker.

Spotify requests from the browser are wrapped in `src/client/spotify.ts`. Every
response is validated with Effect Schema and every failure is a declared error.

# Usage

```bash
git clone https://github.com/oscartbeaumont/spotistats
cd spotistats/
pnpm i
pnpm dev
```

`pnpm dev` applies pending migrations to this checkout's local D1 database before
starting the server. Local migrations and the Vite plugin both use
`.cloudflare/state`, so a new worktree starts with an empty but usable database.
Local stats are separate from production; connect stats locally to collect plays.

# Secrets

Listening-stats sync needs the Spotify app's client secret. Create `.dev.vars`
in the project root (it is git-ignored):

```bash
SPOTIFY_CLIENT_SECRET=your-client-secret
```

The Spotify app must also have `http://127.0.0.1:5173/account/stats/callback`
registered as a redirect URI.

# Music discovery

Music discovery is behind the PostHog feature flag `music-discovery`. The nav
link and the `/discover` route both consult the flag, and a missing, unloaded or
failed flag keeps the feature off, so the rollout fails closed. In a production
build the flag comes from PostHog for the signed-in person; in development the
feature is enabled so it can be worked on locally.

`/discover` builds a reviewable selection of up to 30 tracks. New selections
use Spotify recommendations seeded by tracked favourites (or Spotify top tracks
when there is no stored history), excluding recorded listens and liked songs.
Rediscovery uses the top 100 repeated tracks not played for 90 days; Blend
alternates both sources. Each primary artist gets at most three slots.

Chill, Focus, Workout and Upbeat use explicit Spotify musical-attribute filters,
not an AI model or inferred emotions. Rediscovery mood filtering requires audio
features. Recommendation, audio-feature and batch-track access must be available
to the Spotify app; denied access is shown as an error, not guessed results.
These capabilities include deprecated/restricted Spotify APIs and must be
verified with the app's actual authorization before release.

Saving requests `playlist-modify-private` separately from normal sign-in. The
user reviews the tracks before creating a private playlist. The browser stores
the draft and save progress in tab session storage across OAuth and reloads.
Creation is never retried automatically. If its response is lost, the user must
check Spotify before starting over. If the playlist ID is known, retrying replaces
its tracks instead of appending duplicates. Signing out or deleting site data
clears the local draft; neither action deletes playlists already saved to Spotify.

# Stories

`/story` is a full-screen, card-by-card recap of listening insights (a
Spotify Wrapped / YouTube Recap style story). It accepts a `range` query
param (`week`, `month`, `sixMonths` or `all`; default `month`) and a
`preview` flag that renders `createPreviewInsights` sample data without an
API call. The dashboard at `/` stays as the "full breakdown", reached from
the story's final card. Cards are built by the pure `buildStoryCards` helper
in `src/lib/story.ts`, and the navigation state is the pure reducer in
`src/lib/storyNav.ts`.

# Checks

```bash
pnpm typecheck   # TypeScript, no emit
pnpm cf-typegen  # Regenerate .cloudflare/types/index.d.ts from cloudflare.config.ts
pnpm build       # Regenerate types, type check, then build the client and the worker
pnpm preview     # Build, then run the production build in workerd
pnpm ship        # Build and deploy with cf
```

`pnpm ship`, not `pnpm deploy`: `deploy` is pnpm's own workspace command, so it
never reaches this script.

# Database

Local migrations run against the same `.cloudflare/state` D1 database as the
development server (not the CLI's default global state directory):

```bash
pnpm db:migrate:local
pnpm db:migrate:remote
```

Migrations are plain SQL files under `migrations/`. Add a new numbered file to
change the schema.
