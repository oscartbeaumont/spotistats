import { LegalLayout, legalLink, type LegalSection } from "~/components/LegalLayout";

const githubIssues = "https://github.com/oscartbeaumont/spotistats/issues";

/**
 * The privacy policy for the rebuilt app.
 *
 * Keep the copy in step with what actually runs: the session cookie in
 * `src/server/session.ts`, the token sealing in `src/server/crypto.ts`, the
 * per-account store in `src/server/userStore`, the R2 lifecycle in
 * `cloudflare.config.ts`, and the YouTube API Services terms the YouTube
 * integration has to disclose.
 */
export default function PrivacyPage() {
  const sections: LegalSection[] = [
    {
      id: "what-we-collect",
      title: "What we collect",
      body: (
        <>
          <p>
            <strong>Your account.</strong> The music service you signed in
            with, the name, email address and avatar that service gives us, and
            the username you choose.
          </p>
          <p>
            <strong>Your plays.</strong> The track, artist, album, the service
            that reported it, and when you listened. A file import can also
            include how long you played the track.
          </p>
          <p>
            <strong>Product analytics.</strong> Anonymous page views, button
            presses and error reports through PostHog. Playlist names and track
            names are never sent.
          </p>
          <p>
            We do not collect advertising identifiers, we do not build an
            advertising profile, and we do not sell anything to anyone.
          </p>
        </>
      ),
    },
    {
      id: "the-services-we-read",
      title: "The services we read",
      body: (
        <>
          <p>
            <strong>Spotify:</strong> recently played tracks, playlists, liked
            songs, saved albums and followed artists. Spotify's API only returns
            your last 50 plays, so a file import fills in the rest.
          </p>
          <p>
            <strong>Apple Music:</strong> the same library when you grant
            MusicKit access. Recent history from Apple is approximate, because
            Apple does not timestamp it; the Play Activity file gives exact
            history.
          </p>
          <p>
            <strong>YouTube Music:</strong> playlists, likes and subscriptions,
            plus a Google Takeout file for your watch history. YouTube has no
            listening-history API.
          </p>
          <p>
            <strong>Last.fm:</strong> your scrobbles, loved tracks and top
            lists, including everything since your Last.fm account began.
          </p>
          <p>
            <strong>SoundCloud:</strong> likes, playlists and followings.
            SoundCloud does not provide listening history.
          </p>
          <p>
            You can turn history syncing off for any connection in Settings →
            Connections. That stops new plays being read; it does not delete
            what we already have. Syncing also pauses automatically after six
            months without a visit; nothing is deleted, and it starts again when
            you come back.
          </p>
        </>
      ),
    },
    {
      id: "files-you-import",
      title: "Files you import",
      body: (
        <>
          <p>
            We accept Spotify's extended streaming history, Apple Music's Play
            Activity CSV, a YouTube Takeout watch history, a Spotistats archive,
            and a generic CSV or JSON file.
          </p>
          <p>
            These files are read in your browser whenever the format allows it;
            only the parsed plays are sent to us. A file you upload to restore a
            backup goes to private storage and is deleted after 7 days.
          </p>
        </>
      ),
    },
    {
      id: "where-your-data-lives",
      title: "Where your data lives",
      body: (
        <>
          <p>
            Account, connection and profile records live in Cloudflare D1. Plays
            and the tracks you have played live in a private per-account store
            (a Cloudflare Durable Object) that only your account can reach.
            Backups and uploads live in Cloudflare R2.
          </p>
          <p>
            Access and refresh tokens are encrypted with AES-256-GCM before they
            are stored, using a key held as a Worker secret. The database never
            holds a readable token.
          </p>
          <p>
            The session cookie is HttpOnly, Secure and SameSite=Lax, and the
            server stores only a hash of it. We set no tracking cookies.
          </p>
        </>
      ),
    },
    {
      id: "your-public-page",
      title: "Your public page",
      body: (
        <>
          <p>
            A public page is opt-in and off by default. When it is on, anyone
            with the link can see your display name, username, avatar if you
            enabled it, your totals, current and longest streak, top artists and
            top tracks.
          </p>
          <p>
            It never shows timestamps, recent plays, now playing, your email or
            the names of your linked service accounts. Turning it off takes
            effect immediately and the link returns 404.
          </p>
        </>
      ),
    },
    {
      id: "backups-and-uploads",
      title: "Backups and uploads",
      body: (
        <>
          <p>
            A backup you generate is downloadable for 24 hours, then deleted.
            The app tells you when the download link expires, and you can keep
            the archive yourself for as long as you like.
          </p>
          <p>
            Restore uploads are deleted after 7 days. A transfer job keeps a
            snapshot of the tracks it matched so a retry does not have to read
            the source again; deleting the job or your account removes it.
          </p>
        </>
      ),
    },
    {
      id: "youtube-api-services",
      title: "YouTube API Services",
      body: (
        <>
          <p>
            Spotistats uses YouTube API Services. By connecting YouTube Music
            you agree to the{" "}
            <a
              class={legalLink}
              href="https://www.youtube.com/t/terms"
              target="_blank"
              rel="noopener noreferrer"
            >
              YouTube Terms of Service
            </a>{" "}
            and the{" "}
            <a
              class={legalLink}
              href="https://policies.google.com/privacy"
              target="_blank"
              rel="noopener noreferrer"
            >
              Google Privacy Policy
            </a>
            .
          </p>
          <p>
            You can revoke our access to your Google account at any time at{" "}
            <a
              class={legalLink}
              href="https://myaccount.google.com/permissions"
              target="_blank"
              rel="noopener noreferrer"
            >
              myaccount.google.com/permissions
            </a>
            . Revoking stops any future reads; delete the connection's history
            in Settings if you want the plays we already have to go too.
          </p>
          <p>
            We store YouTube data only to show your own stats and to write the
            playlists and likes you ask for. We do not share it with anyone
            else.
          </p>
        </>
      ),
    },
    {
      id: "no-ai",
      title: "No AI",
      body: (
        <>
          <p>
            We do not send your listening history, library or imported files to
            any AI service, and we do not train models on your data.
          </p>
          <p>
            Track matching is deterministic: ISRC where both services have it,
            then normalised title, artist and duration comparisons. You review
            the uncertain matches before anything is written.
          </p>
        </>
      ),
    },
    {
      id: "deleting-your-data",
      title: "Deleting your data",
      body: (
        <>
          <p>
            Settings → Data deletes your account, plays, playlists, public page
            and connections immediately. Your username is held for 30 days so it
            cannot be taken over, then freed.
          </p>
          <p>
            You can export everything first as JSON or CSV. If you want a copy of
            what we hold, or have a question about this policy,{" "}
            <a
              class={legalLink}
              href={githubIssues}
              target="_blank"
              rel="noopener noreferrer"
            >
              open an issue on GitHub
            </a>
            .
          </p>
        </>
      ),
    },
  ];

  return (
    <LegalLayout
      title="Privacy policy"
      updated="8 December 2026"
      intro={
        <p>
          Spotistats keeps a copy of your listening history so you can see it,
          move it and delete it. This page explains exactly what we hold, why,
          and how to get rid of it.
        </p>
      }
      sections={sections}
      draft="This text needs Oscar's review before cutover."
    />
  );
}
