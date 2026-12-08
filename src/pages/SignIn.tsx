import { useSearchParams } from "@solidjs/router";
import { createMemo, createSignal, For, onSettled, Show } from "solid-js";

import type { ServiceId } from "~/api";
import { capture } from "~/client/analytics";
import { api } from "~/client/api";
import { clearReloginNotice, readReloginNotice } from "~/client/session";
import { Alert } from "~/ui/Alert";
import { Card } from "~/ui/Card";
import { ServiceIcon } from "~/ui/ServiceIcon";
import { serviceLabels } from "~/ui/services";

/** The message each OAuth error code gets (ARCHITECTURE §5, T11). */
const errorMessages = new Map<string, string>(Object.entries({
  access_denied: "You cancelled the sign-in, so nothing changed.",
  unavailable: "The service was temporarily unavailable. Try again in a moment.",
  rejected: "The service rejected the sign-in. Try again.",
  expired: "That sign-in took too long. Start again.",
  state_mismatch: "Your sign-in session expired. Please try again.",
  missing_code: "The service did not finish the sign-in. Try again.",
  token_expired: "That connection expired. Sign in again to keep syncing.",
  scope_missing: "The service did not grant every permission. Try again.",
  service_unavailable: "This service is not available right now.",
  signin_required: "Sign in first, then connect the other service.",
  not_connected: "That service is not connected to this account.",
  account_mismatch: "That sign-in belongs to a different account.",
  internal: "Something went wrong on our side. Try again in a moment.",
}));

/**
 * The sign-in screen (T28 owns the full page).
 *
 * It already reads `GET /api/config`, so a disabled service is absent rather
 * than a button that fails, and it starts the real generic OAuth flow.
 */
export default function SignInPage() {
  const [params] = useSearchParams();
  const [enabledServices, setEnabledServices] = createSignal<ServiceId[] | null>(
    null,
  );
  // Read after hydration, so the first client render matches the server's.
  const [relogin, setRelogin] = createSignal(false);
  const error = createMemo(() => {
    const code = params.error;

    return typeof code === "string"
      ? (errorMessages.get(code) ?? errorMessages.get("internal") ?? null)
      : null;
  });

  onSettled(() => {
    setRelogin(readReloginNotice(window.sessionStorage));

    void api
      .config()
      .then((config) =>
        setEnabledServices(
          (Object.keys(config.services) as ServiceId[]).filter(
            (service) => config.services[service].enabled,
          ),
        ),
      )
      .catch(() => {
        // The defaults are enough: Spotify is the one service on before
        // launch (FLAG_DEFAULTS).
        setEnabledServices(["spotify"]);
      });
  });

  const enabled = createMemo(() => enabledServices() ?? []);

  const returnTo = () => {
    const value = params.return;

    return typeof value === "string" &&
      value.startsWith("/") &&
      !value.startsWith("//")
      ? value
      : "/";
  };

  const startUrl = (service: ServiceId) => {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const query = new URLSearchParams({
      intent: "signin",
      access: "read",
      return: returnTo(),
      tz: timezone,
    });

    return `/api/auth/${service}/start?${query.toString()}`;
  };

  return (
    <main class="mx-auto w-full max-w-[1440px] px-page py-12 md:py-20">
      <div class="grid gap-12 lg:grid-cols-[minmax(0,1fr)_minmax(22rem,28rem)]">
        <div>
          <p class="text-small font-semibold uppercase tracking-[0.18em] text-mute">
            Sign in
          </p>
          <h1 class="mt-4 max-w-[16ch] text-display text-ink">
            Pick up where your listening left off.
          </h1>
          <p class="mt-6 max-w-[48ch] text-body text-mute">
            One account across every service you listen on. Sign in with the
            one you already use; connect the rest later in Settings.
          </p>
        </div>

        <Card title="Sign in to Spotistats" class="self-start">
          <Show when={error()}>
            {(message) => (
              <Alert tone="danger" title="Sign-in failed" class="mb-4" role="alert">
                {message()}
              </Alert>
            )}
          </Show>

          <Show when={relogin()}>
            <Alert tone="warn" title="Sign in again" class="mb-4" role="status">
              We have rebuilt Spotistats. Sign in again; your listening history
              is safe.
            </Alert>
          </Show>

          <Show
            when={enabledServices() !== null}
            fallback={
              <div class="grid gap-2">
                <div class="skeleton h-11 rounded-control" />
                <div class="skeleton h-11 rounded-control" />
              </div>
            }
          >
            <div class="grid gap-2">
              <For each={enabled()}>
                {(service, index) => (
                  <a
                    href={startUrl(service)}
                    onClick={() => {
                      capture("login_started", { source: "signin_page" });
                      clearReloginNotice(window.sessionStorage);
                    }}
                    class={
                      index() === 0
                        ? "no-underline inline-flex h-11 items-center justify-center gap-2 rounded-control bg-ink px-4 font-semibold text-white"
                        : "no-underline inline-flex h-11 items-center justify-center gap-2 rounded-control border border-line bg-surface px-4 font-semibold text-ink hover:border-mute/40"
                    }
                  >
                    <ServiceIcon
                      service={service}
                      size="sm"
                      tone={index() === 0 ? "ink" : "quiet"}
                    />
                    {serviceLabels[service]}
                  </a>
                )}
              </For>
            </div>

            <Show when={enabled().length === 0}>
              <Alert tone="info">
                No services are available right now. Try again shortly.
              </Alert>
            </Show>
          </Show>

          <p class="mt-5 text-small text-mute">
            By signing in you agree to the <a href="/terms" class="underline">terms</a>{" "}
            and <a href="/privacy" class="underline">privacy policy</a>.
          </p>
        </Card>
      </div>
    </main>
  );
}
