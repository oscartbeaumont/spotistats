import { LegalLayout, legalLink, legalList, type LegalSection } from "~/components/LegalLayout";

const advisories =
  "https://github.com/oscartbeaumont/spotistats/security/advisories/new";

/**
 * How Spotistats protects your data and how to report a problem.
 *
 * This page describes the model, not every measure; keep it true to
 * `src/server/session.ts`, `src/server/crypto.ts` and `src/server/userStore`.
 */
export default function SecurityPage() {
  const sections: LegalSection[] = [
    {
      id: "how-we-protect-your-account",
      title: "How we protect your data",
      body: (
        <>
          <p>
            <strong>Hosted on Cloudflare.</strong> Spotistats runs entirely on
            Cloudflare's current platform. The app, your account records, your
            listening history and your files are all stored there, so we run no
            servers of our own.
          </p>
          <p>
            <strong>Your history is kept separately.</strong> Each person's
            listening history lives in its own store, partitioned by account.
            Requests for your data can only reach your store.
          </p>
          <p>
            <strong>Encrypted in transit and at rest.</strong> All traffic to
            Spotistats uses HTTPS, and stored data is encrypted at rest. The
            tokens that connect your music services are encrypted with modern
            encryption before they are stored, with keys kept separate from the
            data.
          </p>
          <p>
            <strong>Limited access.</strong> Uploads and backups are private and
            can only be fetched by the signed-in account they belong to.
            Access to the infrastructure is restricted to the people who
            run Spotistats, and only when needed to operate the service.
          </p>
          <p>
            <strong>Sign-in through your music service.</strong> You sign in
            with a service you already use, so Spotistats never sees or stores
            your password. Sessions are held in a secure cookie that scripts on
            the page cannot read.
          </p>
          <p>
            No service can promise perfect security. If we learn of a breach
            that affects your data, we will tell you and explain what we are
            doing about it.
          </p>
        </>
      ),
    },
    {
      id: "reporting-a-vulnerability",
      title: "Reporting a vulnerability",
      body: (
        <>
          <p>
            Please report security issues privately through{" "}
            <a
              class={legalLink}
              href={advisories}
              target="_blank"
              rel="noopener noreferrer"
            >
              GitHub's private security advisories
            </a>
            . Do not open a public issue for a suspected vulnerability.
          </p>
          <p>
            Include enough detail to reproduce the problem: the URL, the steps,
            and what you expected to happen. We will acknowledge your report and
            keep you updated while we investigate.
          </p>
        </>
      ),
    },
    {
      id: "scope",
      title: "Scope",
      body: (
        <>
          <p>In scope:</p>
          <ul class={legalList}>
            <li>
              The Spotistats web app at <code>spotistats.otbeaumont.me</code>{" "}
              and its API.
            </li>
            <li>The source in this repository, including the Worker.</li>
            <li>
              Authentication and session handling, including the OAuth flows for
              every connected service.
            </li>
            <li>
              Access to another user's plays, library, tokens or public profile
              settings.
            </li>
          </ul>
          <p>Out of scope:</p>
          <ul class={legalList}>
            <li>The music services' own apps and APIs.</li>
            <li>
              Denial of service, spam, or automated traffic against the hosted
              site.
            </li>
            <li>
              Reports from automated scanners without a concrete, exploitable
              finding.
            </li>
          </ul>
        </>
      ),
    },
    {
      id: "please-dont",
      title: "Please don't",
      body: (
        <ul class={legalList}>
          <li>Access, change or delete data that is not yours.</li>
          <li>Run destructive tests against the hosted service.</li>
          <li>
            Use social engineering, or target the music-service accounts of
            others.
          </li>
        </ul>
      ),
    },
    {
      id: "machine-readable-policy",
      title: "Machine-readable policy",
      body: (
        <p>
          The standard security contact file is served at{" "}
          {/* rel="external" makes @solidjs/router hand the request to the
              browser instead of intercepting it and showing the sign-in page. */}
          <a href="/.well-known/security.txt" rel="external" class={legalLink}>
            /.well-known/security.txt
          </a>
          .
        </p>
      ),
    },
  ];

  return (
    <LegalLayout
      title="Security policy"
      updated="9 December 2026"
      intro={
        <p>
          How Spotistats keeps your account and listening history safe, and how
          to report a security problem.
        </p>
      }
      sections={sections}
    />
  );
}
