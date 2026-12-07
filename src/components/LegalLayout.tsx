import type { JSX } from "@solidjs/web";

import { PublicLayout } from "~/components/PublicLayout";

/**
 * Shared chrome for the public policy pages.
 *
 * These pages are readable without a Spotify session, so they carry the same
 * minimal header as the sign-in screen instead of the authenticated nav. The
 * frame itself lives in PublicLayout so the signed-out 404 can use it too.
 */
export function LegalLayout(props: {
  title: string;
  updated: string;
  children: JSX.Element;
}) {
  return (
    <PublicLayout>
      <main class="mx-auto w-full max-w-3xl p-5 py-10 md:p-10">
        <div class="text-[0.65rem] uppercase tracking-[0.25em] text-[#5c5c5c]">
          Last updated {props.updated}
        </div>
        <h1 class="mt-3 text-display font-black uppercase leading-none tracking-tighter">
          {props.title}
        </h1>
        <div class="mt-8 space-y-8 text-sm leading-7 text-[#333]">
          {props.children}
        </div>
      </main>
    </PublicLayout>
  );
}
