import { For } from "solid-js";

import { buttonStyles } from "~/ui/Button";

/**
 * The overview's first-run card (DESIGN.md → empty-no-history): what turns the
 * page on and where to do it. It replaces the tiles' numbers in the first-run
 * state rather than pretending they are zero, so a new account sees an action
 * instead of four dead tiles.
 *
 * History on means the next sync (or an import) supplies the plays, so the
 * action points at the Library. History off means the switch itself is the
 * action, and that lives in Connections.
 */
export function StatsWelcome(props: { historyOn: boolean; class?: string }) {
  const steps = () =>
    props.historyOn
      ? [
          "Play something on your connected service",
          "It appears here after the next sync",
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

  return (
    <section
      class={`rounded-tile border border-cobalt bg-surface p-pad ${props.class ?? ""}`}
    >
      <h2 class="text-card-title font-semibold text-ink">
        {props.historyOn ? "Waiting for your first plays" : "Turn on history"}
      </h2>
      <p class="mt-2 text-body text-mute">
        {props.historyOn
          ? "History is on. New plays arrive with the next sync — or bring in older plays from a file."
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
      <a
        href={action().href}
        class={`${buttonStyles("primary", "md")} mt-4 w-full`}
      >
        {action().label}
      </a>
    </section>
  );
}
