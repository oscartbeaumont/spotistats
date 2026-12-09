import { For, Show } from "solid-js";

/**
 * A shimmer block shaped like the content it becomes. Skeletons match the final
 * sizes so the swap never shifts the layout.
 */
export function Skeleton(props: {
  variant?: "block" | "text" | "circle";
  /** Lines for `text`; one block otherwise. */
  lines?: number;
  class?: string;
}) {
  const variant = () => props.variant ?? "block";

  return (
    <Show
      when={variant() === "text"}
      fallback={
        <div
          aria-hidden="true"
          class={`skeleton ${
            variant() === "circle" ? "rounded-pill" : "rounded-control"
          } ${props.class ?? ""}`}
        />
      }
    >
      <div aria-hidden="true" class={`flex flex-col gap-2 ${props.class ?? ""}`}>
        <For each={Array.from({ length: props.lines ?? 3 }, (_, index) => index)}>
          {(line) => (
            <div
              class="skeleton h-3 rounded-control"
              style={{ width: line === (props.lines ?? 3) - 1 ? "60%" : "100%" }}
            />
          )}
        </For>
      </div>
    </Show>
  );
}

/** A skeleton with the height and padding of a Card. */
export function CardSkeleton(props: { class?: string }) {
  return (
    <div
      aria-hidden="true"
      class={`rounded-tile bg-surface p-pad ${props.class ?? ""}`}
    >
      <div class="skeleton h-4 w-32 rounded-control" />
      <div class="skeleton mt-4 h-40 w-full rounded-control" />
    </div>
  );
}
