import { LegalLayout } from "~/components/LegalLayout";

/**
 * The terms of service (T35 owns the copy).
 *
 * A short placeholder keeps the route honest until the legal rewrite: the
 * links in the footer and on the sign-in screen must not 404.
 */
export default function TermsPage() {
  return (
    <LegalLayout title="Terms of Service" updated="8 December 2026">
      <section>
        <h2 class="eyebrow mb-2">The service</h2>
        <p>
          Spotistats keeps a copy of your listening history and library so you
          can see your own numbers, move a library between music services, and
          take your data with you.
        </p>
      </section>
      <section>
        <h2 class="eyebrow mb-2">Your account</h2>
        <p>
          You sign in through the music service you already use. You are
          responsible for the account you use, and you can delete everything
          Spotistats stores from Settings at any time.
        </p>
      </section>
      <section>
        <h2 class="eyebrow mb-2">Acceptable use</h2>
        <p>
          Do not use Spotistats to break another service's terms, to access
          someone else's data, or to attack the service. The security page says
          how to report a problem.
        </p>
      </section>
      <section>
        <h2 class="eyebrow mb-2">Changes</h2>
        <p>
          These terms will be reviewed before the rebuild launches. Continuing
          to use Spotistats means you accept the version in force.
        </p>
      </section>
    </LegalLayout>
  );
}
