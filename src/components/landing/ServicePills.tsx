import { For, Show } from "solid-js";

import type { ServiceId } from "~/api";
import {
  landingServiceOrder,
  serviceDescriptions,
  serviceNames,
  servicesSummary,
} from "~/lib/landing";
import { ServiceIcon } from "~/ui/ServiceIcon";

function Status(props: { enabled: boolean }) {
  return (
    <span
      class={`ml-auto inline-flex shrink-0 items-center rounded-pill px-1.5 py-0.5 text-[0.6875rem] font-medium ${
        props.enabled ? "bg-up-bg text-up" : "bg-prev text-mute"
      }`}
    >
      {props.enabled ? "Available" : "Planned"}
    </span>
  );
}

function Pill(props: { id: ServiceId; enabled: boolean }) {
  const name = () => serviceNames[props.id];
  const description = () => serviceDescriptions[props.id];
  const body = (
    <>
      <ServiceIcon
        service={props.id}
        size="sm"
        tone={props.enabled ? "solid" : "quiet"}
      />
      <span class="min-w-0 flex-1">
        <span class="block text-[0.875rem] font-semibold md:inline">{name()}</span>
        <span class="block text-small text-mute md:hidden">{description()}</span>
      </span>
      <Status enabled={props.enabled} />
    </>
  );

  // A planned service is not a dead link: it names what is coming without
  // pretending the visitor can press it.
  return (
    <Show
      when={props.enabled}
      fallback={
        <div
          aria-label={`${name()}, planned`}
          class="flex min-h-14 items-center gap-3 px-4 py-3 md:min-h-0 md:gap-2.5 md:rounded-control md:border md:border-line/70 md:px-3 md:py-2.5"
        >
          {body}
        </div>
      }
    >
      <a
        href="/signin"
        class="no-underline flex min-h-14 items-center gap-3 px-4 py-3 text-ink transition-colors duration-[var(--dur-hover)] hover:bg-prev/40 md:min-h-0 md:gap-2.5 md:rounded-control md:border md:border-line md:bg-surface md:px-3 md:py-2.5 md:hover:bg-surface"
        aria-label={`Sign in with ${name()}`}
      >
        {body}
      </a>
    </Show>
  );
}

/**
 * The services strip.
 *
 * Phones get the row list from the mobile reference (name, what it can do,
 * status); from `md` it becomes the horizontal pills the desktop frame draws.
 * Both read one list, so a flag cannot change one without the other.
 */
export function ServicePills(props: { enabled: readonly ServiceId[] }) {
  const live = () => new Set(props.enabled);
  const available = () => live().size;

  return (
    <section aria-labelledby="landing-services" class="border-y border-line">
      <div class="mx-auto w-full max-w-[1440px] px-page">
        <div class="flex flex-col gap-5 py-7 md:flex-row md:items-center md:justify-between md:gap-8">
          <div class="flex items-end justify-between gap-4 md:block md:w-[300px] md:shrink-0">
            <div>
              <h2
                id="landing-services"
                class="text-[1.0625rem] font-bold tracking-[-0.02em] text-ink"
              >
                <span class="md:hidden">Works with what you already use</span>
                <span class="hidden md:inline">Bring the services you listen on</span>
              </h2>
              <p class="mt-1 hidden text-[0.875rem] text-mute md:block">
                {servicesSummary(props.enabled)}
              </p>
            </div>
            <p class="shrink-0 text-small text-mute md:hidden">
              {available()} available
            </p>
          </div>

          <ul class="divide-y divide-line overflow-hidden rounded-tile bg-surface md:flex md:flex-1 md:flex-wrap md:items-center md:justify-end md:gap-2 md:divide-y-0 md:overflow-visible md:rounded-none md:bg-transparent">
            <For each={landingServiceOrder}>
              {(id) => (
                <li class="md:min-w-0">
                  <Pill id={id} enabled={live().has(id)} />
                </li>
              )}
            </For>
          </ul>
        </div>
      </div>
    </section>
  );
}
