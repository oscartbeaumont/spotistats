<p align="center">
  <img width="128" height="128" src="public/icon-512.png" alt="Spotistats logo" />
</p>

<h1 align="center">Spotistats</h1>

<p align="center">
  <strong>Your listening, kept and explained.</strong>
  <br />
  Streaming apps only remember your last few plays. Spotistats keeps the whole story,
  then turns it into stats you'll actually want to look at.
</p>

## Features

- **Connect your services.** Spotify works today. Apple Music, YouTube Music, Last.fm and SoundCloud are coming soon. Sign in with any connected service and add more from Settings. If two services report the same play, it only counts once.
- **See your stats.** Top artists, tracks and albums over any time range, plus a weekly summary.
- **Get a monthly story.** A short, shareable recap of each month's listening.
- **Keep your full history.** Spotistats saves every play as it happens. You can also import your Spotify, Apple Music or YouTube data export to go further back.
- **Back up your library.** Download your playlists, liked songs, saved albums and followed artists as one archive, and restore them whenever you like.
- **Move between services.** Transfer playlists and likes from one service to another. You review every match before anything is written.
- **Share a public profile.** Optional and off by default. It lives at `/@username` and only shows totals and your top artists and tracks.

## Privacy

Recording your history is opt-in. Public profiles never show timestamps, recent plays or what you're playing right now. You can disconnect a service or delete your account and all its data at any time. See the [privacy policy](https://spotistats.otbeaumont.me/privacy).

## Contributing

Spotistats is built with [SolidJS](https://www.solidjs.com), [Effect](https://effect.website), [Vite](https://vite.dev) and [Tailwind CSS](https://tailwindcss.com). It runs on [Cloudflare Workers](https://workers.cloudflare.com) using [Durable Objects](https://developers.cloudflare.com/durable-objects/), [D1](https://developers.cloudflare.com/d1/), [R2](https://developers.cloudflare.com/r2/) and [Queues](https://developers.cloudflare.com/queues/). Design and architecture notes are in [`docs/redesign`](docs/redesign).