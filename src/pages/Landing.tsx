import { buttonStyles } from "~/ui/Button";
import { Card } from "~/ui/Card";

/**
 * The signed-out home (T27 owns the full page).
 *
 * It exists now so `/` can be server-rendered correctly for a visitor without
 * a session, and so the shell has a real public page to navigate to.
 */
export default function LandingPage() {
  return (
    <main class="mx-auto w-full max-w-[1440px] px-page py-16 md:py-24">
      <p class="text-small font-semibold uppercase tracking-[0.18em] text-mute">
        Your listening, kept
      </p>
      <h1 class="mt-4 max-w-[18ch] text-display text-ink">
        Every play you have made, in one place you own.
      </h1>
      <p class="mt-6 max-w-[54ch] text-body text-mute">
        Spotistats keeps a running history across the services you listen on,
        then turns it into the numbers Wrapped only shows once a year. Sign in
        with the service you already use.
      </p>

      <div class="mt-8 flex flex-wrap items-center gap-3">
        <a href="/signin" class={buttonStyles("primary", "lg")}>
          Get started
        </a>
        <a href="/privacy" class={buttonStyles("secondary", "lg")}>
          What we store
        </a>
      </div>

      <div class="mt-16 grid gap-gap md:grid-cols-3">
        <Card title="History that lasts">
          <p class="text-body text-mute">
            A running log of what you played, not a four-week window that
            forgets.
          </p>
        </Card>
        <Card title="Moves with you">
          <p class="text-body text-mute">
            Bring a library from one service to another, with matches you can
            review first.
          </p>
        </Card>
        <Card title="Yours to take">
          <p class="text-body text-mute">
            Export every listen, back up a library, and delete it all in one
            place.
          </p>
        </Card>
      </div>
    </main>
  );
}
