import type { JSX } from "@solidjs/web";

import { Card } from "~/ui/Card";

/**
 * The stand-in for a screen whose task has not landed yet.
 *
 * Every route in `src/lib/routes.ts` has a page so the shell, the navigation
 * and the redirects can be reviewed on their own. T27 to T35 replace these
 * bodies; the shell, titles and layout already belong to the final app.
 */
export function PlaceholderPage(props: {
  eyebrow: string;
  title: string;
  description: string;
  /** What the finished screen will do, in one sentence. */
  coming?: string;
  children?: JSX.Element;
}) {
  return (
    <main class="mx-auto w-full max-w-[1440px] px-page py-8 md:py-10">
      <p class="text-small font-semibold uppercase tracking-[0.18em] text-mute">
        {props.eyebrow}
      </p>
      <h1 class="mt-2 text-h2 text-ink">{props.title}</h1>
      <p class="mt-3 max-w-[62ch] text-body text-mute">{props.description}</p>

      <Card class="mt-8 max-w-[62ch]">
        <p class="text-small text-mute">
          {props.coming ?? "This screen is being rebuilt. The route, the shell and the navigation around it already work."}
        </p>
      </Card>

      {props.children}
    </main>
  );
}
