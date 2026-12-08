import { LegalLayout, legalLink, legalList, type LegalSection } from "~/components/LegalLayout";

const advisories =
  "https://github.com/oscartbeaumont/spotistats/security/advisories/new";

/** How the rebuilt app protects an account and how to report a problem. */
export default function SecurityPage() {
  const sections: LegalSection[] = [
    {
      id: "how-we-protect-your-account",
      title: "How we protect your account",
      body: (
        <>
          <p>
            <strong>Sessions.</strong> Signing in sets a single{" "}
            <code>ss_session</code> cookie: 32 random bytes, HttpOnly, Secure,
            SameSite=Lax, valid for 30 days and extended at most once an hour
            while you use the app. The database stores only the SHA-256 hash of
            the token, so a leaked database does not contain a usable session.
          </p>
          <p>
            <strong>Cross-site requests.</strong> Every mutating request under{" "}
            <code>/api/</code> must carry an <code>Origin</code> header naming
            the site, on top of SameSite. The OAuth callback is the one
            deliberate exception.
          </p>
          <p>
            <strong>Service tokens.</strong> Access and refresh tokens are
            encrypted with AES-256-GCM and a random 12-byte IV per value before
            they reach storage. The key is a Worker secret and never leaves the
            server.
          </p>
          <p>
            <strong>OAuth.</strong> Every authorization flow uses a random,
            single-use state that expires after 10 minutes and is bound to the
            browser that started it. Codes are exchanged server-side; your music
            service password is never seen by Spotistats.
          </p>
          <p>
            <strong>Your data.</strong> Plays live in a per-account store that
            only your account can address. Uploads and backups are private R2
            objects, reachable only through an authenticated route, and expire
            on a schedule.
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
            and what you expected to happen. We will acknowledge the report and
            keep you updated as we investigate.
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
      updated="8 December 2026"
      intro={
        <p>
          How Spotistats stores your account and listening history, what it does
          to keep other people out, and how to report a problem.
        </p>
      }
      sections={sections}
    />
  );
}
