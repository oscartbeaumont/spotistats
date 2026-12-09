import { Match, Show, Switch } from "solid-js";
import type { JSX } from "@solidjs/web";

export type CardHeading = "h2" | "h3" | "h4";

/** A white panel: title row (title left, action right), then content. */
export function Card(props: {
  title?: JSX.Element;
  action?: JSX.Element;
  heading?: CardHeading;
  /** Removes the padding when the card holds a full-bleed table or list. */
  flush?: boolean;
  /**
   * A panel that acts like a link or button lifts on hover. A card that only
   * holds content must stay still, or the hover promises a press it cannot
   * take.
   */
  interactive?: boolean;
  class?: string;
  children: JSX.Element;
}) {
  const lifts = () => props.interactive === true;

  return (
    <section
      class={`${lifts() ? "lift " : ""}min-w-0 rounded-tile bg-surface ${
        props.flush ? "" : "p-pad"
      } ${props.class ?? ""}`}
    >
      <Show when={props.title !== undefined || props.action !== undefined}>
        <header
          class={`flex items-center justify-between gap-4 ${props.flush ? "p-pad pb-0" : ""}`}
        >
          <Show when={props.title !== undefined}>
            <Switch
              fallback={
                <h2 class="text-card-title font-semibold text-ink">{props.title}</h2>
              }
            >
              <Match when={props.heading === "h3"}>
                <h3 class="text-card-title font-semibold text-ink">{props.title}</h3>
              </Match>
              <Match when={props.heading === "h4"}>
                <h4 class="text-card-title font-semibold text-ink">{props.title}</h4>
              </Match>
            </Switch>
          </Show>
          <Show when={props.action !== undefined}>
            <div class="shrink-0 text-small text-mute">{props.action}</div>
          </Show>
        </header>
      </Show>
      <div
        class={
          props.flush
            ? ""
            : props.title !== undefined || props.action !== undefined
              ? "mt-3"
              : ""
        }
      >
        {props.children}
      </div>
    </section>
  );
}
