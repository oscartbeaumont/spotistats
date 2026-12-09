import { For } from "solid-js";

import { LegalLayout, legalLink, legalList, type LegalSection } from "~/components/LegalLayout";
import { retentionRows } from "~/lib/privacy";

const githubIssues = "https://github.com/oscartbeaumont/spotistats/issues";

/** Opens an external reference in a new tab. */
function External(props: { href: string; children: string }) {
  return (
    <a class={legalLink} href={props.href} target="_blank" rel="noopener noreferrer">
      {props.children}
    </a>
  );
}

/**
 * The privacy policy.
 *
 * Keep the copy in step with what actually runs: the session cookie in
 * `src/server/session.ts`, the per-account store in `src/server/userStore`,
 * the R2 lifecycle in `cloudflare.config.ts`, analytics in
 * `src/client/analytics.ts`, and the YouTube API Services terms the YouTube
 * integration has to disclose. Retention periods live in `src/lib/privacy.ts`.
 */
export default function PrivacyPage() {
  const sections: LegalSection[] = [
    {
      id: "what-we-collect",
      title: "What we collect",
      body: (
        <>
          <p>
            <strong>Account information.</strong> When you sign in, the music
            service you use gives us your name, email address, avatar and an
            account identifier. We also store the username you choose, your
            settings, and whether the provider verified that email address.
          </p>
          <p>
            <strong>Connected services.</strong> For each service you connect,
            we store the account identifier it gives us and the access tokens
            needed to read from it, and write to it when you ask us to.
          </p>
          <p>
            <strong>Listening history.</strong> If you turn on history for a
            service, we store each play: the track, artist and album, the
            service that reported it, and when you listened. Imported files can
            also include how long you played each track.
          </p>
          <p>
            <strong>Library data.</strong> Playlists, liked songs, saved albums
            and followed artists, read so we can show them to you and move them
            between services when you ask.
          </p>
          <p>
            <strong>Uploads and backups.</strong> Files you upload to restore a
            backup, and the backup archives you ask us to generate.
          </p>
          <p>
            <strong>Usage and error data.</strong> Pages viewed, actions taken
            in the app, error reports, and basic device and browser information.
            See <a class={legalLink} href="#cookies-and-local-storage">Cookies and local storage</a>.
          </p>
          <p>
            We do not collect advertising identifiers, build advertising
            profiles, or sell personal information.
          </p>
        </>
      ),
    },
    {
      id: "how-we-use-it",
      title: "How we use it",
      body: (
        <>
          <p>We use this information to:</p>
          <ul class={legalList}>
            <li>sign you in and keep your account secure;</li>
            <li>
              sync, store and show your listening history and statistics;
            </li>
            <li>
              copy playlists and likes between services when you ask us to;
            </li>
            <li>show your public page, if you turn it on;</li>
            <li>
              contact you about your account, and send optional product emails
              if you leave that setting on;
            </li>
            <li>understand how the app is used and fix problems.</li>
          </ul>
          <p>
            We process your data to provide the service you signed up for, and
            for our legitimate interest in keeping it secure and working well.
            Optional product emails can be turned off at any time in Settings.
            We only send them to an address a linked provider has verified; an
            unverified custom address is not used for marketing.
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
            History sync is off until you turn it on for a service. What we can
            read depends on each service:
          </p>
          <ul class={legalList}>
            <li>
              <strong>Spotify:</strong> recently played tracks, playlists, liked
              songs, saved albums and followed artists. Spotify only returns
              your last 50 plays, so older history comes from a file import.
            </li>
            <li>
              <strong>Apple Music:</strong> your library, once you grant
              MusicKit access. Apple does not timestamp recent plays, so recent
              history is approximate; the Play Activity file gives exact
              history.
            </li>
            <li>
              <strong>YouTube Music:</strong> playlists, likes and
              subscriptions. Watch history comes from a Google Takeout file,
              because YouTube has no listening-history API.
            </li>
            <li>
              <strong>Last.fm:</strong> scrobbles, loved tracks and top lists,
              back to when your Last.fm account began.
            </li>
            <li>
              <strong>SoundCloud:</strong> likes, playlists and followings.
              SoundCloud does not provide listening history.
            </li>
          </ul>
          <p>
            You can turn history sync off for any connection in Settings →
            Connections. This stops new plays being read but does not delete
            plays already stored. Sync also pauses after six months without a
            visit and resumes when you return; nothing is deleted.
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
            You can import Spotify extended streaming history, an Apple Music
            Play Activity CSV, a YouTube Takeout watch history, a Spotistats
            archive, or a generic CSV or JSON file.
          </p>
          <p>
            Where the format allows, the file is read in your browser and only
            the plays it contains are sent to us. A file uploaded to restore a
            backup is kept in private storage and deleted after 7 days.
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
            Spotistats runs on Cloudflare. Your account and settings, your
            listening history, and your uploads and backups are stored on
            Cloudflare's infrastructure. Each person's listening history is
            kept in its own separate store.
          </p>
          <p>
            Data is encrypted in transit and at rest, and the tokens for your
            connected services are encrypted before they are stored. Our{" "}
            <a class={legalLink} href="/security">
              security policy
            </a>{" "}
            explains this in more detail.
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
            Your public page is off by default. If you turn it on, anyone with
            the link can see your display name and username, plus whichever of
            these you choose to show: your avatar, your totals and streaks, your
            top artists and your top tracks.
          </p>
          <p>
            It never shows individual plays or their times, what you are
            playing now, your email address, or your connected accounts. When
            you turn it off, the page stops being available straight away.
          </p>
        </>
      ),
    },
    {
      id: "sharing",
      title: "Who we share it with",
      body: (
        <>
          <p>
            We do not sell or rent your personal information. We share it only
            with the providers that help us run the service, and only as needed
            for that:
          </p>
          <ul class={legalList}>
            <li>
              <strong>Cloudflare</strong> hosts the app and stores all account
              data, listening history, uploads and backups.
            </li>
            <li>
              <strong>PostHog</strong> receives usage and error data. Requests
              are routed through our own domain first.
            </li>
            <li>
              <strong>The music services you connect</strong> receive the
              requests needed to read your data or make the changes you ask
              for, such as creating a playlist.
            </li>
          </ul>
          <p>
            We may also disclose information if the law requires it. These
            providers may process data outside your country, including in the
            United States.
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
            A backup you generate can be downloaded for 24 hours and is then
            deleted. The app shows when the link expires. Once downloaded, the
            archive is yours to keep.
          </p>
          <p>
            Restore uploads are deleted after 7 days. A transfer keeps a record
            of the tracks it matched so it can be retried without reading the
            source again; deleting the transfer or your account removes it.
          </p>
        </>
      ),
    },
    {
      id: "what-we-keep",
      title: "What we keep, and for how long",
      body: (
        <>
          <p>
            We keep account data and listening history for as long as you have
            an account, unless you delete it sooner. Other records are kept for
            the periods below.
          </p>
          <dl class="divide-y divide-line rounded-control border border-line bg-surface px-4">
            <For each={retentionRows}>
              {(row) => (
                <div class="flex flex-wrap items-baseline justify-between gap-2 py-3">
                  <dt class="text-body text-mute">{row.what}</dt>
                  <dd class="text-body text-ink">{row.keptFor}</dd>
                </div>
              )}
            </For>
          </dl>
        </>
      ),
    },
    {
      id: "youtube-api-services",
      title: "YouTube API Services",
      body: (
        <>
          <p>
            Spotistats uses YouTube API Services. By connecting YouTube Music,
            you agree to the{" "}
            <External href="https://www.youtube.com/t/terms">YouTube Terms of Service</External>{" "}
            and acknowledge the{" "}
            <External href="https://policies.google.com/privacy">Google Privacy Policy</External>.
          </p>
          <p>
            We use YouTube data only to show your own statistics and to create
            the playlists and likes you ask for. We do not share it with anyone
            else.
          </p>
          <p>
            You can revoke our access to your Google account at any time at{" "}
            <External href="https://myaccount.google.com/permissions">
              myaccount.google.com/permissions
            </External>
            . Revoking access stops future reads. To remove plays already
            stored, delete that connection's history in Settings.
          </p>
        </>
      ),
    },
    {
      id: "deleting-your-data",
      title: "Your choices and rights",
      body: (
        <>
          <p>
            <strong>Delete your account.</strong> Settings → Data deletes your
            account, plays, playlists, public page and connections. Deletion
            starts as soon as you confirm, and any remaining copies are removed
            within 24 hours. Your username is reserved for 30 days so no one
            else can claim it, then released.
          </p>
          <p>
            <strong>Clear your history.</strong> You can remove every stored
            play without closing your account. Your connections stay in place,
            so syncing continues into a fresh history.
          </p>
          <p>
            <strong>Export your data.</strong> You can download your history as
            JSON or CSV at any time.
          </p>
          <p>
            Depending on where you live, you may also have the right to access,
            correct or restrict the use of your personal information, or to
            object to how it is used. To make a request, see{" "}
            <a class={legalLink} href="#contact">Contact</a>.
          </p>
        </>
      ),
    },
    {
      id: "cookies-and-local-storage",
      title: "Cookies and local storage",
      body: (
        <>
          <p>
            We set one cookie to keep you signed in. It cannot be read by
            scripts on the page and is only sent over secure connections.
          </p>
          <p>
            Our analytics, provided by PostHog, store an identifier in your
            browser so visits can be counted and errors traced. When you are
            signed in, this is linked to your account.
          </p>
          <p>
            The app also uses your browser's local storage for small
            preferences, such as the service you last signed in with. We do not
            use advertising or cross-site tracking cookies.
          </p>
        </>
      ),
    },
    {
      id: "children",
      title: "Children",
      body: (
        <p>
          Spotistats is not directed at children. You must be old enough to
          hold an account with the music service you sign in with. If you
          believe a child has given us personal information, contact us and we
          will delete it.
        </p>
      ),
    },
    {
      id: "changes",
      title: "Changes to this policy",
      body: (
        <p>
          We may update this policy as the service changes. The date at the top
          shows when it was last revised. If a change significantly affects how
          we use your data, we will make it clear in the app.
        </p>
      ),
    },
    {
      id: "contact",
      title: "Contact",
      body: (
        <p>
          For questions about this policy or to make a privacy request,{" "}
          <External href={githubIssues}>open an issue on GitHub</External>. Do
          not include personal information in a public issue; we will arrange a
          private way to continue if needed.
        </p>
      ),
    },
  ];

  return (
    <LegalLayout
      title="Privacy policy"
      updated="9 December 2026"
      intro={
        <p>
          Spotistats keeps a copy of your listening history so you can view it,
          move it and delete it. This policy explains what we collect, why we
          collect it, who we share it with, and the choices you have.
        </p>
      }
      sections={sections}
    />
  );
}