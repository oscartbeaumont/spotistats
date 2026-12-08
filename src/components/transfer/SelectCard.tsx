import { Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { CheckIcon } from "./icons";

export type PillTone = "up" | "down" | "quiet";

const pillTones: Record<PillTone, string> = {
  up: "bg-up-bg text-up",
  down: "bg-down-bg text-down",
  quiet: "bg-prev text-mute",
};

/** The small status chip in a card's title row. */
export function Pill(props: { tone?: PillTone; children: JSX.Element }) {
  return (
    <span
      class={`inline-flex shrink-0 items-center rounded-pill px-1.5 py-0.5 text-[0.6875rem] font-medium ${pillTones[props.tone ?? "quiet"]}`}
    >
      {props.children}
    </span>
  );
}

/**
 * One choice in a single-select list, drawn as a whole card.
 *
 * The radio is the card's first child and hidden: both labels point at it, so
 * the header and the tick in the footer select the same card, the browser
 * supplies arrow-key switching inside the group, and the tick's checked style
 * can key off the peer. Links and disclosures stay outside the labels, where a
 * nested control cannot swallow the click.
 */
export function SelectCard(props: {
  /** Shared by the radio input and its labels; unique on the page. */
  id: string;
  /** The value the radio carries; defaults to the id. */
  value?: string;
  name: string;
  selected: boolean;
  disabled?: boolean;
  onSelect?: (id: string) => void;
  title: string;
  subtitle: string;
  icon: JSX.Element;
  status?: { readonly label: string; readonly tone: PillTone };
  /** The sentence under the divider: what happens, or why it can't. */
  note: JSX.Element;
  /** Coral for a note that stops the card, like a missing permission. */
  noteTone?: "mute" | "danger";
  /** The right-hand action beside the note, like "Why?" or "Reconnect". */
  aside?: JSX.Element;
  /** Extra content shown while this card is selected, like a file picker. */
  children?: JSX.Element;
}) {
  const radioId = () => `${props.id}-radio`;
  const titleId = () => `${props.id}-title`;
  const noteId = () => `${props.id}-note`;

  const header = (
    <>
      {props.icon}
      {/* The floor lets the status pill wrap below the name rather than
          squeezing it at 200% text. */}
      <span class="min-w-[8rem] flex-1">
        <span id={titleId()} class="block text-body font-semibold text-ink">
          {props.title}
        </span>
        <span class="mt-0.5 block text-small text-mute">{props.subtitle}</span>
      </span>
      <Show when={props.status}>
        {(status) => <Pill tone={status().tone}>{status().label}</Pill>}
      </Show>
    </>
  );

  return (
    <section
      class={`group min-w-0 rounded-tile bg-surface transition-[box-shadow] duration-[var(--dur-hover)] ${
        props.selected ? "shadow-[inset_0_0_0_2px_var(--color-ink)]" : ""
      }`}
      aria-labelledby={titleId()}
    >
      <input
        id={radioId()}
        type="radio"
        name={props.name}
        value={props.value ?? props.id}
        checked={props.selected}
        disabled={props.disabled}
        onChange={(event) => props.onSelect?.(event.currentTarget.value)}
        aria-labelledby={titleId()}
        aria-describedby={noteId()}
        class="peer sr-only"
      />

      <Show
        when={props.disabled !== true}
        fallback={
          <div class="flex flex-wrap items-start gap-4 p-4 md:p-[18px]">
            {header}
          </div>
        }
      >
        <label
          for={radioId()}
          class="flex cursor-pointer flex-wrap items-start gap-4 rounded-t-tile p-4 md:p-[18px]"
        >
          {header}
        </label>
      </Show>

      <div class="flex items-start justify-between gap-3 border-t border-line px-4 py-3 md:px-[18px]">
        <div
          class={`min-w-0 text-small ${props.noteTone === "danger" ? "text-down" : "text-mute"}`}
        >
          <p id={noteId()}>{props.note}</p>
        </div>
        <div class="flex shrink-0 items-center gap-3">
          {props.aside}
          <Show when={props.disabled !== true}>
            <label
              for={radioId()}
              aria-hidden="true"
              class="grid size-6 shrink-0 cursor-pointer place-items-center rounded-pill border border-line text-white transition-colors duration-[var(--dur-hover)] group-has-[:checked]:border-cobalt group-has-[:checked]:bg-cobalt group-has-[:focus-visible]:outline-2 group-has-[:focus-visible]:outline-offset-2 group-has-[:focus-visible]:outline-cobalt [&>svg]:opacity-0 group-has-[:checked]:[&>svg]:opacity-100"
            >
              <CheckIcon class="size-3.5 transition-opacity duration-[var(--dur-hover)]" />
            </label>
          </Show>
        </div>
      </div>

      <Show when={props.selected && props.children !== undefined}>
        <div class="border-t border-line px-4 py-4 md:px-[18px]">{props.children}</div>
      </Show>
    </section>
  );
}

/** The ring around a service's icon at the top of a card. */
export function IconBubble(props: { children: JSX.Element }) {
  return (
    <span class="grid size-11 shrink-0 place-items-center rounded-pill bg-prev/70 text-ink">
      {props.children}
    </span>
  );
}
