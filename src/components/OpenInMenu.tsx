import {
  createMenuController,
  Menu,
  MenuContent,
  MenuItem,
} from "@ui-sdk/solid/menu";
import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";

import type { OpenInTarget } from "~/lib/openIn";
import { serviceLabel } from "~/ui/services";

/**
 * A clickable Overview row.
 *
 * One connected service means the row is a plain link to that item. Several
 * mean the row opens a menu of providers, which keeps the list compact while
 * still letting someone choose where to open it. With none connected the row
 * stays plain text.
 */

const glyphClass =
  "size-3.5 shrink-0 text-mute transition-colors group-hover:text-ink group-focus-visible:text-ink";

const affordanceClass = `${glyphClass} ml-1`;

function ExternalLinkGlyph(props: { class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class={props.class ?? glyphClass}
    >
      <path d="M7 17 17 7" />
      <path d="M8 7h9v9" />
    </svg>
  );
}

function ChevronGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class={affordanceClass}
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

const itemClass =
  "flex h-10 cursor-pointer select-none items-center gap-2 rounded-control px-3 text-body text-ink no-underline outline-none data-highlighted:bg-prev";

export function OpenInMenu(props: {
  /** Every connected service that can open this item, in app order. */
  readonly targets: readonly OpenInTarget[];
  /** Visible row markup: the cover, text, counts and bar. */
  readonly children: JSX.Element;
  /** The action's name, such as "Open Neon Skyline by Aurora Vale". */
  readonly label: string;
  /** Row layout classes; the interactive element receives them. */
  readonly class: string;
}) {
  const menu = createMenuController();
  let trigger: HTMLButtonElement | undefined;

  const single = () =>
    props.targets.length === 1 ? props.targets[0] : undefined;

  const rowClass = () => `group ${props.class}`;

  return (
    <Show
      when={single()}
      fallback={
        <Show
          when={props.targets.length > 1}
          fallback={<div class={props.class}>{props.children}</div>}
        >
          <Menu controller={menu}>
            <button
              ref={(element) => (trigger = element)}
              type="button"
              aria-haspopup="menu"
              aria-label={`${props.label} in another service (opens in a new tab)`}
              class={`${rowClass()} w-full cursor-pointer border-0 bg-transparent p-0 text-left outline-none focus-visible:bg-prev focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cobalt`}
              onClick={() => {
                if (trigger !== undefined) void menu.open({ anchor: trigger });
              }}
            >
              {props.children}
              <ChevronGlyph />
            </button>

            <MenuContent
              side="bottom"
              align="end"
              collisionPadding={16}
              aria-label={`${props.label} in`}
              class="min-w-44 rounded-tile border border-line bg-surface p-1 font-sans text-small shadow-[0_18px_40px_rgb(18_18_18_/_0.16)]"
            >
              <For each={props.targets}>
                {(target) => (
                  <MenuItem
                    value={target.service}
                    class={itemClass}
                    render={(item) => (
                      <a
                        {...item}
                        href={target.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      />
                    )}
                  >
                    <span class="flex-1">{serviceLabel(target.service)}</span>
                    <ExternalLinkGlyph class={glyphClass} />
                  </MenuItem>
                )}
              </For>
            </MenuContent>
          </Menu>
        </Show>
      }
    >
      {(target) => (
        <a
          href={target().url}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={`${props.label} in ${serviceLabel(
            target().service,
          )} (opens in a new tab)`}
          class={`${rowClass()} w-full no-underline outline-none focus-visible:bg-prev focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cobalt`}
        >
          {props.children}
          <ExternalLinkGlyph class={affordanceClass} />
        </a>
      )}
    </Show>
  );
}
