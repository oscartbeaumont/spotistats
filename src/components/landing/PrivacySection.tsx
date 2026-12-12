import { For } from "solid-js";

import { ArrowRightIcon, CodeIcon, DownloadIcon, ShieldIcon, TrashIcon } from "./Icons";

const points = [
  {
    title: "Off by default",
    copy: "Plays are only saved after you turn history on.",
    icon: ShieldIcon,
    tone: "bg-cobalt text-white",
  },
  {
    title: "Delete anytime",
    copy: "Clear your history or delete your account in Settings.",
    icon: TrashIcon,
    tone: "bg-coral text-ink",
  },
  {
    title: "Export",
    copy: "Download every play as CSV or JSON.",
    icon: DownloadIcon,
    tone: "bg-lilac text-ink",
  },
  {
    title: "Open source",
    copy: "The code is public on GitHub.",
    icon: CodeIcon,
    tone: "bg-butter text-ink",
  },
] as const;

/** The ink privacy band: the promise on the left, four specifics on the right. */
export function PrivacySection() {
  return (
    <section id="privacy" class="bg-ink text-white">
      <div class="mx-auto flex w-full max-w-[1440px] flex-col gap-8 px-page py-12 lg:flex-row lg:items-center lg:justify-between lg:gap-16 lg:py-14">
        <div class="reveal max-w-[460px]">
          <p class="font-mono text-small text-butter">Privacy</p>
          <h2 class="mt-2 text-h2 text-white">You control your data.</h2>
          <p class="mt-3 text-body leading-[1.5] text-white/70">
            History is off until you turn it on. You can export your plays or
            delete them whenever you like.
          </p>
          <a
            href="/privacy"
            class="no-underline mt-4 inline-flex items-center gap-1.5 text-small font-semibold text-white hover:underline"
          >
            Read the privacy policy
            <ArrowRightIcon class="size-4" />
          </a>
        </div>

        <ul class="reveal grid flex-1 gap-3 sm:grid-cols-2">
          <For each={points}>
            {(point) => (
              <li class="flex items-start gap-3 rounded-tile border border-white/10 bg-white/5 p-4">
                <span class={`grid size-9 shrink-0 place-items-center rounded-[10px] ${point.tone}`}>
                  <point.icon class="size-[18px]" />
                </span>
                <span class="min-w-0">
                  <span class="block text-[0.9375rem] font-bold tracking-[-0.02em] text-white">
                    {point.title}
                  </span>
                  <span class="mt-0.5 block text-small leading-[1.4] text-white/70">
                    {point.copy}
                  </span>
                </span>
              </li>
            )}
          </For>
        </ul>
      </div>
    </section>
  );
}
