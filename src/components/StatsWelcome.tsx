import { For } from "solid-js";

import { buttonStyles } from "~/ui/Button";

/**
 * The overview's empty rail (DESIGN.md → empty-no-history): what turns the
 * page on and where to do it. It replaces the tiles' numbers in the empty
 * state rather than pretending they are zero.
 */
export function StatsWelcome(props: { historyOn: boolean; class?: string }) {
  const steps = () =>
    props.historyOn
      ? [
          "Your connection is on and history consent is recorded",
          "Play something in your music service",
          "Come back here: your first chart appears within a minute",
        ]
      : [
          "Open Settings → Connections",
          "Choose a service and turn on History sync",
          "Come back here: your first chart appears within a minute",
        ];
  return (
    <section
      class={`rounded-tile border border-cobalt bg-surface p-pad ${props.class ?? ""}`}
    >
      <h2 class="text-card-title font-semibold text-ink">
        {props.historyOn ? "Waiting for your first plays" : "Turn on history"}
      </h2>
      <p class="mt-2 text-body text-mute">
        {props.historyOn
          ? "History is on. The next time you listen, your tiles and charts fill in."
          : "One switch per service. Spotistats reads the plays you allow and keeps them for you."}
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
        href="/settings/connections"
        class={`${buttonStyles("primary", "md")} mt-4 w-full`}
      >
        Go to connections
      </a>
    </section>
  );
}
