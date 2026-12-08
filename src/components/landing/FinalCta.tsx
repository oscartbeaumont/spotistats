import { For } from "solid-js";

import type { ServiceId } from "~/api";

import { StartActions } from "./StartActions";

const kept = [
  { label: "Listens kept", value: "1,734", tone: "bg-butter text-ink" },
  { label: "Day streak", value: "12", tone: "bg-coral text-ink" },
  { label: "Artists found", value: "96", tone: "bg-lilac text-ink" },
] as const;

/** The last cobalt tile, with the same actions as the hero. */
export function FinalCta(props: { enabled: readonly ServiceId[] }) {
  return (
    <section id="start" class="mx-auto w-full max-w-[1440px] px-page py-24 md:py-28">
      <div class="flex flex-col justify-between gap-10 rounded-[28px] bg-cobalt p-8 md:p-16 lg:flex-row lg:items-center lg:gap-12">
        <div class="min-w-0">
          <h2 class="max-w-[720px] text-headline text-white">
            Start keeping your listening history today.
          </h2>
          <StartActions enabled={props.enabled} tone="cobalt" class="mt-8" />
        </div>

        <ul class="grid w-full shrink-0 gap-3 lg:w-[340px]">
          <For each={kept}>
            {(tile) => (
              <li
                class={`flex items-center justify-between gap-4 rounded-[16px] px-5 py-4 ${tile.tone}`}
              >
                <span class="text-[0.9375rem] font-semibold">{tile.label}</span>
                <span class="font-sans text-[1.875rem] font-bold tracking-[-0.035em]">
                  {tile.value}
                </span>
              </li>
            )}
          </For>
        </ul>
      </div>
    </section>
  );
}
