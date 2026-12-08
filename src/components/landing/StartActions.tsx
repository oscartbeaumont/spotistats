import { For, Show } from "solid-js";

import type { ServiceId } from "~/api";
import { capture } from "~/client/analytics";
import {
  authStartPath,
  ctaLabel,
  landingServices,
  needsServicePicker,
} from "~/lib/landing";
import { buttonStyles } from "~/ui/Button";
import { Dialog, DialogContent, DialogTrigger } from "~/ui/Dialog";
import { ServiceIcon } from "~/ui/ServiceIcon";

import { ArrowRightIcon } from "./Icons";

/** The browser's IANA zone; the account's days and hours are local to it. */
function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/** Leaves the page for a service's OAuth flow, carrying the browser zone. */
function beginSignIn(service: ServiceId): void {
  capture("login_started", { source: "landing" });
  window.location.assign(authStartPath(service, browserTimezone()));
}

/**
 * The two primary calls to action.
 *
 * One live service goes straight to sign-in, named ("Connect Spotify"). A
 * choice of services opens a picker first; each item starts that service's
 * OAuth flow with the browser's timezone, so the new account is local from the
 * first sync. The sample account is always one click away.
 */
export function StartActions(props: {
  enabled: readonly ServiceId[];
  /** `paper` on the page, `cobalt` on the final cobalt tile. */
  tone?: "paper" | "cobalt";
  /** Off on the sample page, where the link would point at itself. */
  sampleLink?: boolean;
  class?: string;
}) {
  const tone = () => props.tone ?? "paper";
  const label = () => ctaLabel(props.enabled);
  const primaryClass = () =>
    buttonStyles(tone() === "cobalt" ? "inverse" : "primary", "lg");

  return (
    <div class={`flex flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-center ${props.class ?? ""}`}>
      <Show
        when={needsServicePicker(props.enabled)}
        fallback={
          <a
            href="/signin"
            class={primaryClass()}
            onClick={() => capture("login_started", { source: "landing" })}
          >
            {label()}
            <ArrowRightIcon class="size-4" />
          </a>
        }
      >
        <Dialog>
          <DialogTrigger variant={tone() === "cobalt" ? "inverse" : "primary"} size="lg">
            {label()}
            <ArrowRightIcon class="size-4" />
          </DialogTrigger>
          <DialogContent
            title="Choose a service"
            description="Sign in with the service you already use. You can connect the rest later in Settings."
          >
            <ul class="grid gap-2">
              <For each={landingServices(props.enabled).filter((service) => service.enabled)}>
                {(service) => (
                  <li>
                    <button
                      type="button"
                      onClick={() => beginSignIn(service.id)}
                      class="flex w-full items-center gap-3 rounded-control border border-line bg-surface p-3 text-left transition-colors duration-[var(--dur-hover)] hover:bg-prev/50"
                    >
                      <ServiceIcon service={service.id} tone="solid" />
                      <span class="min-w-0 flex-1">
                        <span class="block text-body font-semibold text-ink">
                          {service.name}
                        </span>
                        <span class="block text-small text-mute">
                          {service.description}
                        </span>
                      </span>
                      <ArrowRightIcon class="size-4 shrink-0 text-mute" />
                    </button>
                  </li>
                )}
              </For>
            </ul>
          </DialogContent>
        </Dialog>
      </Show>

      <Show when={props.sampleLink ?? true}>
        <a
          href="/?sample=1"
          class={buttonStyles(tone() === "cobalt" ? "inverse-outline" : "secondary", "lg")}
        >
          Explore a sample account
        </a>
      </Show>
    </div>
  );
}
