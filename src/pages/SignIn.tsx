import { useSearchParams } from "@solidjs/router";
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";

import type { ServiceId } from "~/api";
import { capture, loginFailureReason } from "~/client/analytics";
import { api } from "~/client/api";
import { clearReloginNotice, readReloginNotice } from "~/client/session";
import { ServiceIcon } from "~/ui/ServiceIcon";
import { serviceLabels } from "~/ui/services";
import {
  beginLoginAttempt,
  clearLoginAttempt,
  lastUsedService,
  orderEnabledServices,
  readLastUsedService,
  rememberLastUsedService,
  signInNotice,
  type SignInNotice,
} from "~/lib/signin";

/**
 * The direct sign-in page (T28), kept for OAuth callbacks, old links and the
 * error and relogin notices. Landing visitors use the sign-in dialog instead.
 *
 * One button per enabled service, last-used first. A disabled service is
 * absent rather than a button that fails (ARCHITECTURE §9). The OAuth error
 * code in the URL becomes the red notice above the buttons; an expired or
 * rebuilt session becomes the butter notice below them. The return URL still
 * decides where the callback lands.
 */
export default function SignInPage() {
  const [params] = useSearchParams();
  const [enabledServices, setEnabledServices] = createSignal<ServiceId[] | null>(
    null,
  );
  // Read after hydration, so the first client render matches the server's.
  const [relogin, setRelogin] = createSignal(false);
  const [remembered, setRemembered] = createSignal<ServiceId | null>(null);

  let noticeRef: HTMLDivElement | undefined;

  const errorCode = () => {
    const value = params.error;

    return typeof value === "string" && value !== "" ? value : null;
  };

  const provider = () => remembered();

  const failure = createMemo(() => {
    const notice = signInNotice(errorCode(), provider());

    return notice?.tone === "danger" ? notice : null;
  });

  // `?error=relogin` and the pre-redesign notice share one butter card.
  const reloginNotice = createMemo((): SignInNotice | null => {
    const fromUrl = signInNotice(errorCode(), provider());

    if (fromUrl?.tone === "warn") return fromUrl;

    if (!relogin()) return null;

    return {
      tone: "warn",
      title: "Sign in again",
      description:
        "Spotistats has been rebuilt, so you need to sign in once more. Your listening history is still here.",
    };
  });

  onSettled(() => {
    setRelogin(readReloginNotice(window.sessionStorage));
    setRemembered(readLastUsedService(window.localStorage));

    const reason = loginFailureReason(errorCode());

    if (reason !== null) {
      clearLoginAttempt(window.sessionStorage);
      capture("login_failed", { reason });
    }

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

  // The error and relogin states are announced and focused, so a keyboard
  // or screen-reader arrival does not have to find them (T28 acceptance).
  createEffect(
    () => failure() !== null || reloginNotice() !== null,
    (hasNotice) => {
      if (hasNotice) noticeRef?.focus();
    },
  );

  const enabled = createMemo(() => enabledServices() ?? []);
  const ordered = createMemo(() =>
    orderEnabledServices(enabled(), remembered()),
  );
  const lastUsed = createMemo(() => lastUsedService(enabled(), remembered()));

  const returnTo = () => {
    const value = params.return;

    return typeof value === "string" &&
      value.startsWith("/") &&
      !value.startsWith("//")
      ? value
      : "/overview";
  };

  const startUrl = (service: ServiceId) => {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const query = new URLSearchParams({
      intent: "signin",
      access: "read",
      return: returnTo(),
      tz: timezone,
    });

    return "/api/auth/" + service + "/start?" + query.toString();
  };

  return (
    <main class="page-enter mx-auto w-full max-w-[1440px] px-page pb-16 pt-[72px] md:pt-14">
      <div class="mx-auto w-full max-w-[460px]">
        <p class="text-small font-semibold uppercase tracking-[0.18em] text-mute">
          Spotistats
        </p>
        <h1 class="mt-4 text-headline text-ink [overflow-wrap:anywhere]">
          Sign in
        </h1>
        <p class="mt-4 text-body text-mute">
          Choose the service you listen on. You can add others later.
        </p>

        <section class="mt-8 min-w-0 lg:rounded-tile lg:bg-surface lg:p-6">
          <Show when={failure()}>
            {(notice) => (
              <div
                ref={noticeRef}
                tabindex="-1"
                role="alert"
                // The notice is focused on arrival so a screen reader reads
                // it; it is not a control, so it must not draw the control
                // ring. The global :focus-visible rule is unlayered and beats
                // the utility, hence the inline style.
                style={{ outline: "none" }}
                class="mb-4 rounded-control bg-down-bg p-4 text-small text-down outline-none"
              >
                <div class="flex items-start gap-2.5">
                  <ErrorIcon />
                  <div class="min-w-0">
                    <p class="font-semibold">{notice().title}</p>
                    <p class="mt-0.5">{notice().description}</p>
                  </div>
                </div>
              </div>
            )}
          </Show>

          <Show
            when={enabledServices() !== null}
            fallback={
              // The server renders the documented default (Spotify) as a real
              // link before `/api/config` answers, so a crawler or a visitor
              // whose JavaScript fails still sees the primary action. The
              // resolved list replaces it once the client knows the flags.
              <div class="grid gap-3">
                <a
                  href={startUrl("spotify")}
                  onClick={() => startSignIn("spotify")}
                  class="press no-underline inline-flex h-12 items-center justify-center gap-2 rounded-control bg-ink px-4 text-body font-semibold text-white transition-colors duration-[var(--dur-hover)] hover:bg-ink/90 lg:h-11"
                >
                  <ServiceIcon service="spotify" size="sm" tone="bare" />
                  <span>{serviceLabels.spotify}</span>
                </a>
              </div>
            }
          >
            <div class="grid gap-3">
              <For each={ordered()}>
                {(service, index) => {
                  const primary = () => index() === 0;

                  return (
                    <a
                      href={startUrl(service)}
                      onClick={() => startSignIn(service)}
                      class={
                        "press no-underline inline-flex h-12 items-center justify-center gap-2 rounded-control px-4 text-body font-semibold transition-colors duration-[var(--dur-hover)] lg:h-11 " +
                        (primary()
                          ? "bg-ink text-white hover:bg-ink/90"
                          : "border border-line bg-surface text-ink hover:border-mute/40")
                      }
                    >
                      <ServiceIcon service={service} size="sm" tone="bare" />
                      <span>{serviceLabels[service]}</span>
                      <Show when={service === lastUsed()}>
                        <span
                          class={
                            "rounded-pill px-2 py-0.5 text-[0.6875rem] font-medium " +
                            (primary()
                              ? "bg-white/15 text-white/80"
                              : "bg-prev text-mute")
                          }
                        >
                          Last used
                        </span>
                      </Show>
                    </a>
                  );
                }}
              </For>
            </div>

            <Show when={enabled().length === 0}>
              <p
                role="status"
                class="mt-5 rounded-control bg-prev p-4 text-body text-ink"
              >
                No services are available right now. Try again shortly.
              </p>
            </Show>
          </Show>

          {/* A hairline and an "or" separate the buttons from the relogin
              notice when one follows. */}
          <Show when={reloginNotice()}>
            <div class="my-5 hidden items-center gap-3 text-small text-mute lg:flex">
              <span class="h-px flex-1 bg-line" />
              <span aria-hidden="true">or</span>
              <span class="h-px flex-1 bg-line" />
            </div>
          </Show>

          <Show when={reloginNotice()}>
            {(notice) => (
              <div
                ref={noticeRef}
                tabindex="-1"
                role="status"
                style={{ outline: "none" }}
                class="mt-6 rounded-control bg-butter p-4 text-small text-ink outline-none lg:mt-0"
              >
                <div class="flex items-start gap-2.5">
                  <RefreshIcon />
                  <div class="min-w-0">
                    <p class="font-semibold">{notice().title}</p>
                    <p class="mt-0.5">{notice().description}</p>
                  </div>
                </div>
              </div>
            )}
          </Show>

          <p class="mt-6 border-t border-line pt-4 text-small text-mute">
            New here? Signing in creates your account.
          </p>
          <nav aria-label="Legal" class="mt-2 flex gap-4 text-small text-mute">
            <a href="/privacy" class="no-underline hover:text-ink">
              Privacy
            </a>
            <a href="/terms" class="no-underline hover:text-ink">
              Terms
            </a>
            <a href="/security" class="no-underline hover:text-ink">
              Security
            </a>
          </nav>
        </section>
      </div>
    </main>
  );
}

/** Remembers the choice and records the start before the full-page hop. */
function startSignIn(service: ServiceId): void {
  rememberLastUsedService(window.localStorage, service);
  beginLoginAttempt(window.sessionStorage);
  capture("login_started", { source: "signin_page" });
  clearReloginNotice(window.sessionStorage);
}

/** The circled exclamation in the failure notice. */
function ErrorIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      class="mt-0.5 size-5 shrink-0"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <circle cx="10" cy="10" r="8" />
      <path d="M10 6v5" />
      <path d="M10 14h.01" />
    </svg>
  );
}

/** The refresh arrows in the butter notice. */
function RefreshIcon() {
  return (
    <svg
      viewBox="0 0 20 20"
      class="mt-0.5 size-5 shrink-0"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M16 10a6 6 0 0 1-10.2 4.2" />
      <path d="M4 10a6 6 0 0 1 10.2-4.2" />
      <path d="M14.5 2.5v3.5H11" />
      <path d="M5.5 17.5V14H9" />
    </svg>
  );
}
