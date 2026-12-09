import { For } from "solid-js";

import { LinkIcon, ShieldIcon, SparkIcon } from "./Icons";

const steps = [
  {
    number: "01",
    title: "Connect a service",
    copy: "Sign in with the service you already use. Spotistats only asks for the access the stats actually need.",
    icon: LinkIcon,
  },
  {
    number: "02",
    title: "Turn on history",
    copy: "Opt in and every play is saved from then on, well past the few your app remembers.",
    icon: ShieldIcon,
  },
  {
    number: "03",
    title: "Watch it build",
    copy: "Stats fill in from day one and get richer every week. Come back whenever you like.",
    icon: SparkIcon,
  },
] as const;

/** The three-step explainer, with the reference's 2px rule across each column. */
export function HowItWorks() {
  return (
    <section
      id="how-it-works"
      class="mx-auto w-full max-w-[1440px] px-page pt-24 md:pt-32"
    >
      <p class="font-mono text-small text-cobalt">How it works</p>
      <h2 class="mt-3 max-w-[760px] text-h2 text-ink">
        Three steps, then it runs itself.
      </h2>

      <ol class="mt-10 grid gap-8 md:grid-cols-3">
        <For each={steps}>
          {(step) => (
            <li class="reveal border-t-2 border-ink pt-6">
              <div class="flex items-center justify-between gap-4">
                <span class="font-mono text-[0.875rem] text-cobalt">{step.number}</span>
                <step.icon class="size-[22px]" />
              </div>
              <h3 class="mt-3 text-[1.625rem] font-bold tracking-[-0.035em] text-ink">
                {step.title}
              </h3>
              <p class="mt-2 text-[1rem] leading-[1.5] text-mute">{step.copy}</p>
            </li>
          )}
        </For>
      </ol>
    </section>
  );
}
