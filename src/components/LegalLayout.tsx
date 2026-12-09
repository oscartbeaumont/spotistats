import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

/** One numbered section on a policy page, with the id its contents link uses. */
export interface LegalSection {
  readonly id: string;
  readonly title: string;
  readonly body: JSX.Element;
}

/** The link style the policy body uses for every reference. */
export const legalLink =
  "font-semibold text-ink underline decoration-line underline-offset-4 transition-colors duration-[var(--dur-hover)] hover:decoration-ink";

/** A bulleted list in the policy body. */
export const legalList = "list-disc space-y-2 pl-5 marker:text-mute";

/** The contents rail, shared by the desktop sidebar and the phone disclosure. */
function Contents(props: { sections: readonly LegalSection[]; class?: string }) {
  return (
    <ol class={`space-y-1.5 ${props.class ?? ""}`}>
      <For each={props.sections}>
        {(section) => (
          <li>
            <a
              href={`#${section.id}`}
              class="no-underline text-small text-mute transition-colors duration-[var(--dur-hover)] hover:text-ink"
            >
              {section.title}
            </a>
          </li>
        )}
      </For>
    </ol>
  );
}

/**
 * The chrome and measure for the three policy pages.
 *
 * The reference is a 760px measure with a contents rail at 1440, and a
 * single column with a disclosure under it at 390. The public header names the
 * page beside the wordmark, so this only draws the page body.
 */
export function LegalLayout(props: {
  title: string;
  updated: string;
  intro: JSX.Element;
  sections: readonly LegalSection[];
  /** Marks the copy as awaiting Oscar's review; omit for a settled policy. */
  draft?: string;
}) {
  return (
    <main class="page-enter mx-auto w-full max-w-[1440px] px-page pb-16 pt-4 md:pb-24 md:pt-8">
      <div class="md:grid md:grid-cols-[200px_minmax(0,1fr)] md:gap-12 xl:gap-24">
        <nav aria-label="Contents" class="hidden md:block">
          <p class="font-mono text-[0.6875rem] uppercase tracking-[0.14em] text-mute">
            Contents
          </p>
          <Contents sections={props.sections} class="mt-3" />
        </nav>

        <article class="min-w-0 max-w-[760px]">
          <p class="font-mono text-[0.6875rem] uppercase tracking-[0.14em] text-mute">
            Last updated {props.updated}
            <Show when={props.draft}>
              {" · "}
              <span class="text-ink">Draft</span>
            </Show>
          </p>
          <h1 class="text-headline mt-4 text-ink">{props.title}</h1>
          <div class="mt-4 text-body leading-relaxed text-ink">{props.intro}</div>

          <details class="group mt-6 rounded-control border border-line bg-surface px-4 py-3 md:hidden">
            <summary class="cursor-pointer list-none text-small font-semibold text-ink marker:hidden">
              <span class="flex items-center justify-between gap-3">
                Contents · {props.sections.length} sections
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  class="size-4 text-mute transition-transform duration-[var(--dur-hover)] group-open:rotate-180"
                  aria-hidden="true"
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </span>
            </summary>
            <Contents sections={props.sections} class="mt-3 border-t border-line pt-3" />
          </details>

          <div class="mt-8">
            <For each={props.sections}>
              {(section) => (
                <section class="border-t border-line py-7 md:py-8">
                  <h2
                    id={section.id}
                    class="scroll-mt-24 text-[1.3125rem] font-semibold leading-tight tracking-[-0.02em] text-ink md:text-[1.6875rem]"
                  >
                    {section.title}
                  </h2>
                  <div class="mt-3 space-y-3 text-body leading-[1.55] text-ink [&_code]:rounded-[4px] [&_code]:bg-prev [&_code]:px-1 [&_code]:py-0.5 [&_code]:font-mono [&_code]:text-[0.82em]">
                    {section.body}
                  </div>
                </section>
              )}
            </For>
          </div>

          <Show when={props.draft}>
            {(note) => (
              <aside class="mt-2 rounded-control bg-prev p-4">
                <p class="text-small font-semibold text-ink">Draft for review</p>
                <p class="mt-1 text-small text-mute">{note()}</p>
              </aside>
            )}
          </Show>
        </article>
      </div>
    </main>
  );
}
