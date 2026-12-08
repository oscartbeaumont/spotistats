import { useParams } from "@solidjs/router";

import { Card } from "~/ui/Card";

/** A public profile (T34 owns the full page). */
export default function PublicProfilePage() {
  const params = useParams();

  return (
    <main class="mx-auto w-full max-w-[1440px] px-page py-12 md:py-16">
      <p class="text-small font-semibold uppercase tracking-[0.18em] text-mute">
        Public profile
      </p>
      <h1 class="mt-2 text-display text-ink">@{params.username ?? ""}</h1>
      <Card class="mt-8 max-w-[62ch]">
        <p class="text-body text-mute">
          Public profiles are opt-in and private by default. The live summary,
          share card and privacy controls arrive with T34.
        </p>
      </Card>
    </main>
  );
}
