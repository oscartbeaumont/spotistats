import { LogoLockup } from "~/ui/Logo";

import { ArrowRightIcon } from "./Icons";

const sections = [
  { href: "#features", label: "Features" },
  { href: "#how-it-works", label: "How it works" },
  { href: "#faq", label: "FAQ" },
  { href: "/privacy", label: "Privacy" },
] as const;

/**
 * The landing page's own chrome.
 *
 * The landing is the only public page that leaves the shared public shell: it
 * has its own sections to link to, and its reference nav is a product nav
 * rather than the quiet policy nav. Sign-in and the policies keep
 * `PublicLayout`.
 */
export function LandingNav() {
  return (
    <header class="relative z-10 pt-[var(--safe-top)]">
      <div class="mx-auto flex min-h-[72px] w-full max-w-[1440px] flex-wrap items-center justify-between gap-x-4 gap-y-2 px-page py-3 md:h-[72px] md:flex-nowrap md:py-0">
        <a href="/" aria-label="Spotistats home" class="no-underline shrink-0">
          <LogoLockup size={28} class="max-md:gap-2" />
        </a>

        <nav aria-label="Landing" class="hidden items-center gap-8 md:flex">
          {sections.map((section) => (
            <a
              href={section.href}
              class="no-underline text-body text-mute transition-colors duration-[var(--dur-hover)] hover:text-ink"
            >
              {section.label}
            </a>
          ))}
          <a
            href="https://github.com/oscartbeaumont/spotistats"
            rel="external"
            class="no-underline text-body text-mute transition-colors duration-[var(--dur-hover)] hover:text-ink"
          >
            GitHub
          </a>
        </nav>

        <div class="flex shrink-0 items-center gap-1.5">
          <a
            href="/signin"
            class="no-underline inline-flex h-11 shrink-0 items-center whitespace-nowrap px-2 text-body font-semibold text-ink max-[359px]:hidden md:hidden"
          >
            Sign in
          </a>
          <a
            href="/signin"
            class="no-underline hidden h-10 items-center gap-2 rounded-control bg-ink px-4 text-small font-semibold text-white transition-colors duration-[var(--dur-hover)] hover:bg-ink/90 md:inline-flex"
          >
            Sign in
          </a>
          <a
            href="/signin"
            class="no-underline inline-flex h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-control bg-ink px-3.5 text-small font-semibold text-white transition-colors duration-[var(--dur-hover)] hover:bg-ink/90 md:hidden"
          >
            Get started
            <ArrowRightIcon class="size-4" />
          </a>
        </div>
      </div>
    </header>
  );
}
