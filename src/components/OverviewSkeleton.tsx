import { For } from "solid-js";

/**
 * The overview's loading tiles: four blocks in the same `.tile-grid` the real
 * `KpiTiles` uses, at the exact heights the tiles take (128 on a phone, 142
 * from md), so the grid row never changes size when the data lands.
 */
export function TileSkeletonRow() {
  return (
    <div aria-hidden="true" class="tile-grid">
      <For each={[0, 1, 2, 3]}>
        {() => <div class="skeleton h-[128px] rounded-tile md:h-[142px]" />}
      </For>
    </div>
  );
}

/**
 * The overview's loading shape below the grid: the two chart cards, then the
 * two ranked lists. Every block has the height of the real card it becomes
 * (331 and 352), so replacing it is a cross-fade rather than a jump.
 */
export function OverviewSkeleton() {
  return (
    <div aria-hidden="true" class="fade-in">
      <div class="mt-gap grid gap-gap xl:grid-cols-4">
        <div class="skeleton h-[331px] rounded-tile xl:col-span-3" />
        <div class="skeleton h-[331px] rounded-tile" />
      </div>
      <div class="mt-gap grid gap-gap xl:grid-cols-4">
        <div class="skeleton h-[352px] rounded-tile xl:col-span-3" />
        <div class="skeleton h-[352px] rounded-tile" />
      </div>
    </div>
  );
}
