import { For } from "solid-js";

/**
 * The overview's loading shape: four tiles, a wide chart and a rail, then the
 * lists. Every block has the height of the real thing, so the swap is a
 * cross-fade rather than a jump.
 */
export function OverviewSkeleton() {
  return (
    <div aria-hidden="true" class="fade-in">
      <div class="grid grid-cols-2 gap-gap xl:grid-cols-4">
        <For each={[0, 1, 2, 3]}>
          {() => <div class="skeleton h-[132px] rounded-tile md:h-[152px]" />}
        </For>
      </div>
      <div class="mt-gap grid gap-gap xl:grid-cols-4">
        <div class="skeleton h-[300px] rounded-tile xl:col-span-3" />
        <div class="skeleton hidden h-[300px] rounded-tile xl:block" />
      </div>
      <div class="mt-gap grid gap-gap xl:grid-cols-4">
        <div class="skeleton h-[280px] rounded-tile xl:col-span-3" />
        <div class="skeleton hidden h-[280px] rounded-tile xl:block" />
      </div>
    </div>
  );
}
