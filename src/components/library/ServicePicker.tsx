import { For, Show } from "solid-js";

import type { ServiceId } from "~/api";
import { ServiceIcon } from "~/ui/ServiceIcon";
import { serviceLabel } from "~/ui/services";

export interface ServiceOption {
  readonly service: ServiceId;
  /** One line under the name, or null for the plain name only. */
  readonly detail: string | null;
  readonly disabled?: boolean;
  /** Why it cannot be chosen, shown instead of the detail line. */
  readonly reason?: string;
}

/**
 * A single-choice list of services as native radios.
 *
 * Native inputs give the roving focus and arrow-key movement a radio group
 * must have, and the label is the whole 44px row, so a pointer and a keyboard
 * reach the same control. The selected row is cobalt, like the wizard's cards.
 */
export function ServicePicker(props: {
  legend: string;
  name: string;
  options: readonly ServiceOption[];
  value: ServiceId | null;
  onChange: (service: ServiceId) => void;
}) {
  return (
    <fieldset class="min-w-0">
      <legend class="sr-only">{props.legend}</legend>
      <div class="grid gap-2">
        <For each={props.options}>
          {(option) => {
            const checked = () => props.value === option.service;

            return (
              <label
                class={`flex cursor-pointer items-center gap-3 rounded-control border p-3 transition-colors duration-[var(--dur-hover)] ease-[var(--ease-out)] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-cobalt ${
                  option.disabled
                    ? "cursor-not-allowed border-line opacity-55"
                    : checked()
                      ? "border-cobalt bg-cobalt/5"
                      : "border-line hover:border-mute/40"
                }`}
              >
                <input
                  type="radio"
                  class="sr-only"
                  name={props.name}
                  value={option.service}
                  checked={checked()}
                  disabled={option.disabled}
                  onChange={() => props.onChange(option.service)}
                />
                <ServiceIcon service={option.service} size="sm" />
                <span class="min-w-0">
                  <span class="block text-body font-medium text-ink">
                    {serviceLabel(option.service)}
                  </span>
                  <Show when={option.reason ?? option.detail}>
                    {(detail) => (
                      <span class="block text-small text-mute">{detail()}</span>
                    )}
                  </Show>
                </span>
                <span
                  aria-hidden="true"
                  class={`ms-auto inline-flex size-5 shrink-0 items-center justify-center rounded-pill border ${
                    checked() ? "border-cobalt bg-cobalt text-white" : "border-line"
                  }`}
                >
                  <Show when={checked()}>
                    <svg
                      class="size-3"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="3"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                    >
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  </Show>
                </span>
              </label>
            );
          }}
        </For>
      </div>
    </fieldset>
  );
}