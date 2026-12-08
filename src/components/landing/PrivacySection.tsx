import { For } from "solid-js";

import { ArrowRightIcon, CodeIcon, DownloadIcon, ShieldIcon, TrashIcon } from "./Icons";

const points = [
  {
    title: "Opt-in only",
    copy: "Nothing is stored until you turn history on.",
    icon: ShieldIcon,
    tone: "bg-cobalt text-white",
  },
  {
    title: "Delete in one click",
    copy: "Wipe everything Spotistats holds, instantly.",
    icon: TrashIcon,
    tone: "bg-coral text-ink",
  },
  {
    title: "Export anytime",
    copy: "Every play as CSV or JSON, whenever you want.",
    icon: DownloadIcon,
    tone: "bg-lilac text-ink",
  },
  {
    title: "Open source, no AI",
    copy: "Read the code. Your data is never sent to an AI model.",
    icon: CodeIcon,
    tone: "bg-butter text-ink",
  },
] as const;

/** The ink privacy band: the promise on the left, four receipts on the right. */
export function PrivacySection() {
  return (
    <section id="privacy" class="bg-ink text-white">
      <div class="mx-auto flex w-full max-w-[1440px] flex-col gap-10 px-page py-24 md:py-28 lg:flex-row lg:justify-between lg:gap-20">
        <div class="max-w-[520px]">
          <p class="font-mono text-small text-butter">Privacy</p>
          <h2 class="mt-3 text-h2 text-white">Your history is yours.</h2>
          <p class="mt-5 text-[1.125rem] leading-[1.5] text-white/70">
            Spotistats only stores your plays if you switch history on, and you
            can take it all with you or wipe it at any time.
          </p>
          <a
            href="/privacy"
            class="no-underline mt-5 inline-flex items-center gap-1.5 text-[0.9375rem] font-semibold text-white hover:underline"
          >
            Read the privacy policy
            <ArrowRightIcon class="size-4" />
          </a>
        </div>

        <ul class="grid flex-1 gap-4 sm:grid-cols-2">
          <For each={points}>
            {(point) => (
              <li class="reveal flex flex-col gap-3 rounded-tile border border-white/10 bg-white/5 p-6">
                <span class={`grid size-10 place-items-center rounded-[12px] ${point.tone}`}>
                  <point.icon class="size-5" />
                </span>
                <h3 class="text-[1.1875rem] font-bold tracking-[-0.02em] text-white">
                  {point.title}
                </h3>
                <p class="text-[0.9375rem] leading-[1.45] text-white/70">{point.copy}</p>
              </li>
            )}
          </For>
        </ul>
      </div>
    </section>
  );
}
