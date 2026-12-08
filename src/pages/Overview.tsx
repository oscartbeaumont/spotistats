import { Show } from "solid-js";

import { useSession } from "~/client/session";
import { buttonStyles } from "~/ui/Button";
import { Card } from "~/ui/Card";

/**
 * The signed-in home (T29 owns the full page).
 *
 * The headline is the one piece that cannot wait: it names the person who is
 * signed in, which is the clearest proof that server rendering picked the
 * right branch of `/`.
 */
export default function OverviewPage() {
  const session = useSession();

  const account = () => {
    const state = session.state();

    return state.status === "signed-in" ? state.data.account : null;
  };

  return (
    <main class="mx-auto w-full max-w-[1440px] px-page py-8 md:py-10">
      <p class="text-small font-semibold uppercase tracking-[0.18em] text-mute">
        Overview
      </p>
      <h1 class="mt-2 max-w-[24ch] text-display text-ink">
        <Show when={account()} fallback="Your listening, at a glance.">
          Welcome back, {account()?.displayName}.
        </Show>
      </h1>
      <p class="mt-4 max-w-[58ch] text-body text-mute">
        The tiles, charts and top lists arrive with the overview rebuild. Your
        account, the navigation and the shell around this page are already the
        real ones.
      </p>

      <div class="mt-8 grid gap-gap md:grid-cols-2 xl:grid-cols-4">
        <Card title="Listens">
          <p class="text-h2 text-ink">—</p>
          <p class="mt-1 text-small text-mute">Waiting for your first sync</p>
        </Card>
        <Card title="Listening time">
          <p class="text-h2 text-ink">—</p>
          <p class="mt-1 text-small text-mute">Waiting for your first sync</p>
        </Card>
        <Card title="Artists">
          <p class="text-h2 text-ink">—</p>
          <p class="mt-1 text-small text-mute">Waiting for your first sync</p>
        </Card>
        <Card title="Streak">
          <p class="text-h2 text-ink">—</p>
          <p class="mt-1 text-small text-mute">Waiting for your first sync</p>
        </Card>
      </div>

      <Card title="Turn on history" class="mt-8 max-w-[62ch]">
        <p class="text-body text-mute">
          Connect a service and turn on history, and this page fills with your
          numbers. Nothing is recorded until you ask for it.
        </p>
        <a
          href="/settings/connections"
          class={`${buttonStyles("secondary", "sm")} mt-4`}
        >
          Connections
        </a>
      </Card>
    </main>
  );
}
