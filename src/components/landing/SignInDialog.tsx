import { For, Show } from "solid-js";

import type { ServiceId } from "~/api";
import { capture } from "~/client/analytics";
import { authStartPath, signInChoices } from "~/lib/landing";
import { beginLoginAttempt, rememberLastUsedService } from "~/lib/signin";
import { Dialog, DialogContent, DialogTrigger } from "~/ui/Dialog";
import { ServiceIcon } from "~/ui/ServiceIcon";

import { ArrowRightIcon, SpotifyMark } from "./Icons";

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
  rememberLastUsedService(window.localStorage, service);
  beginLoginAttempt(window.sessionStorage);
  capture("login_started", { source: "landing" });
  window.location.assign(authStartPath(service, browserTimezone()));
}

/** The trigger render function every landing sign-in entry point shares. */
type TriggerRender = NonNullable<
  Parameters<typeof DialogTrigger>[0]["render"]
>;

/**
 * The landing page's one sign-in dialog.
 *
 * The hero, final call to action and nav all render this component, so the
 * service options and their OAuth behaviour cannot drift apart. The trigger
 * is drawn by the caller; the dialog part owns focus, Escape and the backdrop.
 */
export function SignInDialog(props: {
  enabled: readonly ServiceId[];
  /** Draws the button that opens the dialog, with the primitive's attributes. */
  trigger: TriggerRender;
}) {
  const choices = () => signInChoices(props.enabled);

  return (
    <Dialog>
      <DialogTrigger render={props.trigger} />
      <DialogContent
        title="Sign in"
        description="Choose the service you listen on. You can add others later."
        initialFocus="[data-signin-option]"
      >
        <Show
          when={choices().length > 0}
          fallback={
            <p
              role="status"
              class="rounded-control bg-prev p-4 text-body text-ink"
            >
              No services are available right now. Try again shortly.
            </p>
          }
        >
          <ul class="grid gap-2">
            <For each={choices()}>
              {(service) => (
                <li>
                  <button
                    type="button"
                    data-signin-option
                    onClick={() => beginSignIn(service.id)}
                    class={
                      "flex min-h-14 w-full items-center gap-3 rounded-control border p-3 text-left transition-colors duration-[var(--dur-hover)] " +
                      (service.id === "spotify"
                        ? "border-[#1DB954]/35 bg-[#1DB954]/[0.07] hover:bg-[#1DB954]/15"
                        : "border-line bg-surface hover:bg-prev/50")
                    }
                  >
                    <Show
                      when={service.id === "spotify"}
                      fallback={
                        <ServiceIcon service={service.id} tone="solid" />
                      }
                    >
                      <SpotifyMark class="size-10" />
                    </Show>
                    <span class="min-w-0 flex-1 text-body font-semibold text-ink">
                      {service.name}
                    </span>
                    <ArrowRightIcon class="size-4 shrink-0 text-mute" />
                  </button>
                </li>
              )}
            </For>
          </ul>
        </Show>
      </DialogContent>
    </Dialog>
  );
}
