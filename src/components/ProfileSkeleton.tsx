import { For } from "solid-js";

const bar = "animate-pulse bg-[var(--paper-sunk)]";

export function ProfileHeaderSkeleton() {
  return (
    <header
      aria-hidden="true"
      class="order-1 border-b-4 border-[var(--ink)] pb-6 xl:col-start-1 xl:row-start-1"
    >
      <div class="flex flex-wrap items-start gap-5">
        <div class={`h-24 w-24 shrink-0 border-4 border-[var(--ink)] md:h-28 md:w-28 ${bar}`} />
        <div class="min-w-0 flex-1 space-y-3 pt-1">
          <div class={`h-2.5 w-24 ${bar}`} />
          <div class={`h-9 w-[min(22rem,70%)] ${bar}`} />
          <div class={`h-2.5 w-44 max-w-full ${bar}`} />
          <div class={`h-2.5 w-28 ${bar}`} />
        </div>
        <div class="flex flex-wrap gap-2 md:ml-auto">
          <div class={`h-10 w-28 border-[3px] border-[var(--ink)] ${bar}`} />
          <div class={`h-10 w-32 border-[3px] border-[var(--ink)] ${bar}`} />
        </div>
      </div>
    </header>
  );
}

export function StatsRailSkeleton() {
  return (
    <div class="space-y-4 xl:sticky xl:top-24" aria-hidden="true">
      <section class="card">
        <div class="mb-4 flex items-start justify-between gap-3">
          <div class="space-y-2">
            <div class={`h-2.5 w-28 ${bar}`} />
            <div class={`h-2 w-36 ${bar}`} />
          </div>
          <div class={`h-9 w-20 border-[3px] border-[var(--ink)] ${bar}`} />
        </div>
        <For each={[0, 1, 2, 3, 4]}>
          {() => (
            <div class="flex items-center gap-3 border-b-[3px] border-[var(--ink)] py-3 last:border-b-0">
              <div class={`h-9 w-9 shrink-0 border-2 border-[var(--ink)] ${bar}`} />
              <div class="min-w-0 flex-1 space-y-2">
                <div class={`h-2.5 w-3/4 ${bar}`} />
                <div class={`h-2 w-1/2 ${bar}`} />
                <div class={`h-2 w-1/3 ${bar}`} />
              </div>
            </div>
          )}
        </For>
      </section>
      <section class="card">
        <div class="mb-3 flex items-center justify-between gap-3">
          <div class={`h-2.5 w-20 ${bar}`} />
          <div class={`h-7 w-12 border-[3px] border-[var(--ink)] ${bar}`} />
        </div>
        <div class="space-y-3">
          <For each={[0, 1, 2]}>
            {() => (
              <div class="flex items-center justify-between gap-2">
                <div class={`h-2 w-20 ${bar}`} />
                <div class={`h-2 w-24 ${bar}`} />
              </div>
            )}
          </For>
        </div>
      </section>
    </div>
  );
}

/** The profile shell, used while the route chunk or its first data load resolves. */
export function ProfileSkeleton() {
  return (
    <main class="page app-main flex-1">
      <div class="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_minmax(20rem,26rem)] xl:items-start">
        <ProfileHeaderSkeleton />
        <aside class="order-2 xl:col-start-2 xl:row-span-2 xl:row-start-1">
          <StatsRailSkeleton />
        </aside>
      </div>
    </main>
  );
}
