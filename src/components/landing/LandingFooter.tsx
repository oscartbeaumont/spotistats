import { LogoLockup } from "~/ui/Logo";

/**
 * The landing footer: the mark, the independence line, and the links the
 * product actually has. The build credit is text, not another logo.
 */
export function LandingFooter() {
  return (
    <footer class="border-t border-line">
      <div class="mx-auto flex w-full max-w-[1440px] flex-col gap-8 px-page py-10 md:flex-row md:items-center md:justify-between">
        <div class="flex flex-col gap-3">
          <a href="/" aria-label="Spotistats home" class="no-underline self-start">
            <LogoLockup size={26} />
          </a>
          <p class="text-small text-mute">
            Independent, and not affiliated with any streaming service.
          </p>
        </div>

        <nav aria-label="Footer" class="flex flex-wrap items-center gap-x-7 gap-y-2 text-small text-mute">
          <a href="/privacy" class="no-underline hover:text-ink">
            Privacy
          </a>
          <a href="/security" class="no-underline hover:text-ink">
            Security
          </a>
          <a
            href="https://github.com/oscartbeaumont/spotistats"
            rel="external"
            class="no-underline hover:text-ink"
          >
            GitHub
          </a>
          <a
            href="https://otbeaumont.me"
            rel="external"
            class="no-underline hover:text-ink"
          >
            Made by Oscar Beaumont
          </a>
        </nav>
      </div>
    </footer>
  );
}
