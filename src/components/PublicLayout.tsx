import type { JSX } from "@solidjs/web";

/**
 * Chrome for pages anyone can read without a Spotify session: the wordmark,
 * links to the policy pages and the site footer. The sign-in screen carries
 * its own layout because it is the pitch, but policy pages and the signed-out
 * 404 sit in this shared frame.
 */
export function PublicLayout(props: { children: JSX.Element }) {
  return (
    <div class="flex min-h-screen flex-col">
      <header class="flex flex-wrap items-center justify-between gap-3 border-b-4 border-[#0a0a0a] p-5">
        <a href="/" class="font-black text-xl tracking-tighter uppercase">
          SPOTISTATS
        </a>
        <nav class="flex flex-wrap items-center gap-5 text-[0.65rem] uppercase tracking-[0.2em] text-[#5c5c5c]">
          <a href="/privacy" class="whitespace-nowrap hover:underline">
            Privacy
          </a>
          <a href="/security" class="whitespace-nowrap hover:underline">
            Security
          </a>
        </nav>
      </header>

      {props.children}

      <footer class="border-t-4 border-[#0a0a0a] p-5 text-[0.65rem] uppercase tracking-[0.2em] text-[#5c5c5c]">
        <div class="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-3">
          <span>Created by Oscar Beaumont</span>
          <a href="/" class="hover:underline">
            Back to Spotistats →
          </a>
        </div>
      </footer>
    </div>
  );
}
