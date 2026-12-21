import { createSignal, For, Show } from "solid-js";

import { Button, buttonStyles } from "~/ui/Button";

/**
 * The overview's first-run card (DESIGN.md → empty-no-history): what turns the
 * page on and where to do it. It replaces the tiles' numbers in the first-run
 * state rather than pretending they are zero, so a new account sees an action
 * instead of four dead tiles.
 *
 * History on means a sync (or an import) supplies the plays, so the action
 * points at the Library. History off means the switch itself is the action,
 * and that lives in Connections. The overview can pass `onEnableHistory` to
 * flip that switch from here, because a fresh account otherwise has to find
 * Settings before it has any reason to stay.
 */
export function StatsWelcome(props: {
  historyOn: boolean;
  /** Turns on history for the connection the overview picked. */
  onEnableHistory?: () => Promise<void>;
  class?: string;
}) {
  const [pending, setPending] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const enable = async () => {
    const run = props.onEnableHistory;

    if (run === undefined) return;

    setPending(true);
    setError(null);

    try {
      await run();
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message !== ""
          ? cause.message
          : "Couldn't turn on history. Try again.",
      );
    } finally {
      setPending(false);
    }
  };

  const steps = () =>
    props.historyOn
      ? [
          "Play something on your connected service",
          "It appears here as soon as the sync finishes",
          "Or import the plays you already have",
        ]
      : [
          "Open Settings → Connections",
          "Turn on history for a service",
          "Your next plays are saved automatically",
        ];

  const action = () =>
    props.historyOn
      ? { href: "/library", label: "Import your history" }
      : { href: "/settings/connections", label: "Open Connections" };

  /** A switch here is only offered when the overview found a connection to flip. */
  const canEnable = () =>
    !props.historyOn && props.onEnableHistory !== undefined;

  return (
    <section
      class={`rounded-tile border border-cobalt bg-surface p-pad ${props.class ?? ""}`}
    >
      <h2 class="text-card-title font-semibold text-ink">
        {props.historyOn ? "Waiting for your first plays" : "Turn on history"}
      </h2>
      <p class="mt-2 text-body text-mute">
        {props.historyOn
          ? "History is on and syncing. Plays appear here as soon as the sync finishes — or bring in older plays from a file."
          : "History is off for every service. Turn it on to start recording plays."}
      </p>
      <ul class="mt-3 space-y-1.5">
        <For each={steps()}>
          {(step) => (
            <li class="flex gap-2 text-small text-ink">
              <span class="mt-1.5 size-1.5 shrink-0 rounded-pill bg-cobalt" aria-hidden="true" />
              {step}
            </li>
          )}
        </For>
      </ul>
      <Show
        when={canEnable()}
        fallback={
          <a
            href={action().href}
            class={`${buttonStyles("primary", "md")} mt-4 w-full`}
          >
            {action().label}
          </a>
        }
      >
        <div class="mt-4 grid gap-2">
          <Button
            variant="primary"
            size="md"
            loading={pending()}
            onClick={() => void enable()}
          >
            Turn on history
          </Button>
          <a href={action().href} class={buttonStyles("secondary", "md")}>
            {action().label}
          </a>
          <Show when={error()}>
            {(message) => (
              <p role="alert" class="text-small text-down">
                {message()}
              </p>
            )}
          </Show>
        </div>
      </Show>
    </section>
  );
}
