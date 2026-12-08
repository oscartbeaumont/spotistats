import { LegalLayout, legalLink, legalList, type LegalSection } from "~/components/LegalLayout";

const githubIssues = "https://github.com/oscartbeaumont/spotistats/issues";

/**
 * The terms of use. Google's OAuth verification expects a public terms page,
 * so this is written to be read on its own rather than as a summary of the
 * privacy policy. Oscar reviews the final wording before cutover.
 */
export default function TermsPage() {
  const sections: LegalSection[] = [
    {
      id: "the-service",
      title: "The service",
      body: (
        <>
          <p>
            Spotistats keeps a copy of your listening history and library so you
            can see your own numbers, back it up and take your data with you.
            Transfers between services are in development and are not available
            yet.
          </p>
          <p>
            Spotistats is free and independent. It is not affiliated with
            Spotify, Apple, Google, Last.fm or SoundCloud.
          </p>
        </>
      ),
    },
    {
      id: "your-account",
      title: "Your account",
      body: (
        <>
          <p>
            You sign in through a music service you already use. That account is
            how you identify yourself here; we never see its password. You are
            responsible for the activity on your Spotistats account and for
            keeping access to the service you signed in with.
          </p>
          <p>
            You must be old enough to use the music services you connect. One
            person should hold one Spotistats account; if you end up with two,
            the app offers to merge them.
          </p>
        </>
      ),
    },
    {
      id: "your-content-and-data",
      title: "Your content and data",
      body: (
        <>
          <p>
            Your listening history, playlists and profile remain yours. You give
            us permission to store and process them only to run the features you
            ask for: stats, exports, backups, transfers and, if you opt in, a
            public page.
          </p>
          <p>
            A public page is off by default. You choose what it shows, and
            turning it off takes effect immediately. The privacy policy explains
            what is stored and how to delete it.
          </p>
        </>
      ),
    },
    {
      id: "acceptable-use",
      title: "Acceptable use",
      body: (
        <>
          <p>Do not use Spotistats to:</p>
          <ul class={legalList}>
            <li>break another service's terms or technical limits;</li>
            <li>access, change or delete someone else's data;</li>
            <li>attack, overload or probe the service;</li>
            <li>
              upload files you do not have the right to use, or that contain
              malware.
            </li>
          </ul>
        </>
      ),
    },
    {
      id: "third-party-services",
      title: "Third-party services",
      body: (
        <>
          <p>
            Your use of Spotify, Apple Music, YouTube Music, Last.fm and
            SoundCloud is governed by their own terms. Connecting YouTube Music
            also means you agree to the{" "}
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
            . You can revoke our access at{" "}
            <a
              class={legalLink}
              href="https://myaccount.google.com/permissions"
              target="_blank"
              rel="noopener noreferrer"
            >
              myaccount.google.com/permissions
            </a>
            .
          </p>
          <p>
            If a service changes or closes its API, the matching Spotistats
            feature may stop working. We will say so in the app rather than
            pretending a transfer succeeded.
          </p>
        </>
      ),
    },
    {
      id: "availability-and-changes",
      title: "Availability and changes",
      body: (
        <>
          <p>
            Spotistats is provided as it is and as it is available. Features can
            change, be paused for maintenance, or be removed. We aim to give
            notice before anything that would delete data, and you can export
            your data at any time.
          </p>
          <p>
            We may update these terms. The version in force is the one on this
            page, and continuing to use Spotistats after a change means you
            accept it.
          </p>
        </>
      ),
    },
    {
      id: "ending-use",
      title: "Ending use",
      body: (
        <>
          <p>
            You can delete your account and everything in it from Settings →
            Data at any time. You can also disconnect a service without deleting
            the history it contributed.
          </p>
          <p>
            We may suspend an account that abuses the service or puts other
            people's data at risk. Where it is reasonable, we will tell you why.
          </p>
        </>
      ),
    },
    {
      id: "liability",
      title: "Liability",
      body: (
        <p>
          Spotistats is a personal project offered without charge. To the extent
          the law allows, it is not liable for indirect or consequential loss,
          or for a music service changing, failing or removing data. Nothing in
          these terms excludes liability that cannot lawfully be excluded.
        </p>
      ),
    },
    {
      id: "contact",
      title: "Contact",
      body: (
        <p>
          Questions about these terms?{" "}
          <a
            class={legalLink}
            href={githubIssues}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open an issue on GitHub
          </a>
          .
        </p>
      ),
    },
  ];

  return (
    <LegalLayout
      title="Terms of service"
      updated="8 December 2026"
      intro={
        <p>
          The rules for using Spotistats. Plain language, no surprises: what the
          service does, what we expect from you, and what happens to your data.
        </p>
      }
      sections={sections}
      draft="This text needs Oscar's review before cutover."
    />
  );
}
