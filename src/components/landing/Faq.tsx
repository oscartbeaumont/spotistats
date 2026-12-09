import { For } from "solid-js";

import { siteFaq } from "~/lib/seo";

/**
 * The landing page's questions section.
 *
 * It renders the same `siteFaq` array that becomes the FAQPage JSON-LD, so a
 * crawler can never read an answer the page does not show. The copy is plain
 * text rather than a disclosure: the questions are the page's SEO and LLM
 * value, and collapsed content is weaker for both.
 */
export function Faq() {
  return (
    <section
      id="faq"
      aria-labelledby="faq-title"
      class="mx-auto w-full max-w-[1440px] px-page pt-24 md:pt-32"
    >
      <div class="flex flex-col gap-6 lg:flex-row lg:items-end lg:justify-between">
        <div class="max-w-[760px]">
          <p class="font-mono text-small text-cobalt">Questions</p>
          <h2 id="faq-title" class="mt-3 text-h2 text-ink">
            The short answers.
          </h2>
        </div>
        <p class="max-w-[380px] text-[1.0625rem] leading-[1.5] text-mute">
          What Spotistats does today, what it does not do yet, and where your
          data goes.
        </p>
      </div>

      <div class="mt-10 grid gap-x-12 gap-y-8 md:grid-cols-2">
        <For each={siteFaq}>
          {(item) => (
            <article class="border-t border-line pt-5">
              <h3 class="text-[1.3125rem] font-bold leading-[1.15] tracking-[-0.03em] text-ink">
                {item.question}
              </h3>
              <p class="mt-2 max-w-[58ch] text-[1rem] leading-[1.5] text-mute">
                {item.answer}
              </p>
            </article>
          )}
        </For>
      </div>
    </section>
  );
}