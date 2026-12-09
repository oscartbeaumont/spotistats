import { Show } from "solid-js";

import { useSession } from "~/client/session";
import { buttonStyles } from "~/ui/Button";

/** The links under the 404, matching the public footer's voice. */
const siteLinks = [
  { href: "/top/tracks", label: "Top music" },
  { href: "/library", label: "Library" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
  { href: "/security", label: "Security" },
] as const;

/**
 * The 404: an unknown path, a private profile and an unknown username all
 * render it with a 404 status, so a private page cannot be detected by its
 * response. It is public, so it works with or without a session.
 */
export default function NotFoundPage() {
  const session = useSession();
  const signedIn = () => session.state().status === "signed-in";

  return (
    <main class="page-enter mx-auto w-full max-w-[1440px] flex-1 px-page pb-12 pt-12 md:pt-20">
      <p class="font-mono text-[0.6875rem] uppercase tracking-[0.14em] text-mute">
        404
      </p>
      <h1 class="text-headline mt-4 text-ink">
        This page left no trace.
      </h1>
      <p class="mt-4 max-w-[52ch] text-body leading-relaxed text-mute">
        The link may be old, or the profile may have been made private. Your own
        listening is right where you left it.
      </p>
      <div class="mt-8 flex flex-col gap-3 sm:flex-row sm:items-center">
        <a
          href={signedIn() ? "/overview" : "/"}
          class={buttonStyles("primary", "md", "w-full sm:w-auto")}
        >
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="size-4"
            aria-hidden="true"
          >
            <path d="M4 12h16" />
            <path d="m13 5 7 7-7 7" />
          </svg>
          {signedIn() ? "Go to your overview" : "Go to the home page"}
        </a>
        <Show when={!signedIn()}>
          <a
            href="/signin"
            class={buttonStyles("secondary", "md", "w-full sm:w-auto")}
          >
            Sign in
          </a>
        </Show>
      </div>

      <nav
        aria-label="Site"
        class="mt-14 flex flex-col gap-y-3 border-t border-line pt-6 text-small text-mute sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-8 sm:gap-y-2 md:mt-20"
      >
        {siteLinks.map((link) => (
          <a
            href={link.href}
            class="no-underline transition-colors duration-[var(--dur-hover)] hover:text-ink"
          >
            {link.label}
          </a>
        ))}
      </nav>
    </main>
  );
}
