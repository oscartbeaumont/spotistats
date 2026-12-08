import { useLocation } from "@solidjs/router";
import { For } from "solid-js";

import type { TopKind } from "~/api";
import { Card } from "~/ui/Card";

const kinds = [
  { kind: "tracks", label: "Tracks", href: "/top/tracks" },
  { kind: "artists", label: "Artists", href: "/top/artists" },
  { kind: "albums", label: "Albums", href: "/top/albums" },
] as const satisfies ReadonlyArray<{
  kind: TopKind;
  label: string;
  href: string;
}>;

/** Top music (T30 owns the full page). */
export default function TopPage() {
  const location = useLocation();
  const current = () =>
    kinds.find((item) => location.pathname.startsWith(item.href)) ?? kinds[0];

  return (
    <main class="mx-auto w-full max-w-[1440px] px-page py-8 md:py-10">
      <p class="text-small font-semibold uppercase tracking-[0.18em] text-mute">
        Top music
      </p>
      <h1 class="mt-2 text-h2 text-ink">What you had on repeat.</h1>

      <nav aria-label="Top music kind" class="mt-6 flex gap-1 border-b border-line">
        <For each={kinds}>
          {(item) => (
            <a
              href={item.href}
              aria-current={current().kind === item.kind ? "page" : undefined}
              class={`no-underline relative px-3 py-2 text-body transition-colors duration-[var(--dur-hover)] ${
                current().kind === item.kind
                  ? "font-semibold text-ink"
                  : "text-mute hover:text-ink"
              }`}
            >
              {item.label}
            </a>
          )}
        </For>
      </nav>

      <Card class="mt-6 max-w-[62ch]">
        <p class="text-body text-mute">
          Your top {current().label.toLowerCase()} appear here once history sync
          has a few plays to count. The range and source controls arrive with
          the page.
        </p>
      </Card>
    </main>
  );
}
