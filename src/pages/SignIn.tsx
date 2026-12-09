import { useSearchParams } from "@solidjs/router";
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";

import type { ServiceId } from "~/api";
import { capture } from "~/client/analytics";
import { api } from "~/client/api";
import { clearReloginNotice, readReloginNotice } from "~/client/session";
import { ServiceIcon } from "~/ui/ServiceIcon";
import { serviceLabels } from "~/ui/services";
import {
  lastUsedService,
  orderEnabledServices,
  readLastUsedService,
  rememberLastUsedService,
  signInNotice,
  type SignInNotice,
} from "~/lib/signin";

/**
 * The sign-in screen (T28).
 *
 * One button per enabled service, last-used first. A disabled service is
 * absent rather than a button that fails (ARCHITECTURE §9). The OAuth error
 * code in the URL becomes the red notice above the buttons; an expired or
 * rebuilt session becomes the butter notice below them. The card is only a
 * card on desktop: at 390 the buttons sit directly on the paper, as designed.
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
        "We have rebuilt Spotistats. Your listening history is safe.",
    };
  });

  onSettled(() => {
    setRelogin(readReloginNotice(window.sessionStorage));
    setRemembered(readLastUsedService(window.localStorage));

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

    return "/api/auth/" + service + "/start?" + query.toString();
  };

  return (
    <main class="page-enter mx-auto w-full max-w-[1440px] px-page pb-16 pt-[72px] md:pt-14">
      <div class="mx-auto grid w-full max-w-[1024px] gap-6 md:gap-10 lg:grid-cols-[minmax(0,1fr)_26rem] lg:items-start lg:gap-8">
        <div>
          <p class="text-small font-semibold uppercase tracking-[0.18em] text-mute">
            Sign in
          </p>
          <h1 class="mt-4 max-w-[470px] text-headline text-ink [overflow-wrap:anywhere]">
            Pick up where your listening left off.
          </h1>

          <p class="mt-6 max-w-[48ch] text-body text-mute lg:hidden">
            One account for every service you listen on. Your history stays
            yours.
          </p>
          <p class="mt-6 hidden max-w-[48ch] text-body text-mute lg:block">
            Spotistats keeps every play you have ever made, in one place you
            own. Sign in with the service you already listen on.
          </p>

          <ul class="mt-6 hidden space-y-3.5 lg:block">
            <For
              each={[
                "Your full history, not just the last few plays",
                "Weekly numbers and a story for every month",
                "Delete everything, any time, in one place",
              ]}
            >
              {(line) => (
                <li class="flex items-start gap-2.5 text-body text-mute">
                  <CheckIcon />
                  <span>{line}</span>
                </li>
              )}
            </For>
          </ul>
        </div>

        <section class="min-w-0 lg:rounded-tile lg:bg-surface lg:p-6">
          <h2 class="hidden text-2xl font-bold tracking-[-0.02em] text-ink lg:block">
            Sign in to Spotistats
          </h2>
          <p class="hidden text-small text-mute lg:block lg:mt-1">
            One button per service. Connect more later in Settings.
          </p>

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
                class="mb-4 rounded-control bg-down-bg p-4 text-small text-down outline-none lg:mt-4"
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
              <div class="mt-0 grid gap-3 lg:mt-5">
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
            <div class="mt-0 grid gap-3 lg:mt-5">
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

          {/* Desktop has a hairline and an "or" between the buttons and the
              notices, and only when a notice follows it; the phone frame goes
              straight to the notice. */}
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
            New here? An account is created the first time you sign in.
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
  capture("login_started", { source: "signin_page" });
  clearReloginNotice(window.sessionStorage);
}

/** The small tick the desktop benefits list uses. */
function CheckIcon() {
  return (
    <svg
      viewBox="0 0 16 16"
      class="mt-0.5 size-4 shrink-0 text-up"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="m3 8.5 3.2 3.2L13 5" />
    </svg>
  );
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
