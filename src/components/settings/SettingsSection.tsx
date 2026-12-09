import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";

/**
 * One top-level area of the Settings page: a plain heading over its content.
 * Every section uses this so the headings share one style, and a deep link's
 * brief cobalt tint lands on the heading it scrolled to.
 */
export function SettingsSection(props: {
  id: string;
  title: string;
  description?: string;
  highlighted?: boolean;
  children: JSX.Element;
}) {
  return (
    <section
      id={props.id}
      class="scroll-mt-24 space-y-3"
      aria-labelledby={`${props.id}-heading`}
    >
      <div>
        <h2
          id={`${props.id}-heading`}
          class={`text-[1.125rem] font-semibold leading-tight tracking-[-0.01em] transition-colors duration-300 ${
            props.highlighted === true ? "text-cobalt" : "text-ink"
          }`}
        >
          {props.title}
        </h2>
        <Show when={props.description}>
          {(description) => (
            <p class="mt-1 max-w-[60ch] text-small text-mute">
              {description()}
            </p>
          )}
        </Show>
      </div>
      {props.children}
    </section>
  );
}