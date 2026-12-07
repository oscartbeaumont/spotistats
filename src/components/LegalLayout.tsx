import type { JSX } from "@solidjs/web";

import { PublicLayout } from "~/components/PublicLayout";

/** Shared chrome for the public policy pages. */
export function LegalLayout(props: {
  title: string;
  updated: string;
  children: JSX.Element;
}) {
  return (
    <PublicLayout>
      <main class="mx-auto w-full max-w-3xl p-5 py-10 md:p-10">
        <div class="eyebrow">Last updated {props.updated}</div>
        <h1 class="text-display mt-3 font-black uppercase leading-none tracking-tighter">
          {props.title}
        </h1>
        <div class="prose mt-8 space-y-8">{props.children}</div>
      </main>
    </PublicLayout>
  );
}
