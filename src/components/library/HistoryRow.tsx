import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";

/**
 * One line of the Library's history list: a title and a short note on the
 * left, its action on the right. On a phone the action drops under the text
 * and takes the full width, so a long label never pushes the row sideways.
 */
export function HistoryRow(props: {
  title: string;
  /** A status chip or similar beside the title. */
  badge?: JSX.Element;
  description: JSX.Element;
  action: JSX.Element;
  /** Progress, results or errors under the row. */
  children?: JSX.Element;
}) {
  return (
    <li class="border-b border-line py-4 first:pt-0 last:border-0 last:pb-0">
      <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <h3 class="text-body font-semibold text-ink">{props.title}</h3>
            <Show when={props.badge}>{props.badge}</Show>
          </div>
          <p class="mt-0.5 text-small text-mute">{props.description}</p>
        </div>
        <div class="flex shrink-0 gap-2 [&>*]:flex-1 sm:[&>*]:flex-none">
          {props.action}
        </div>
      </div>
      {props.children}
    </li>
  );
}
