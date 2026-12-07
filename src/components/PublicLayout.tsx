import type { JSX } from "@solidjs/web";

/** The chrome for the policy pages and the signed-out 404. */
export function PublicLayout(props: { children: JSX.Element }) {
  return (
    <div class="flex min-h-screen flex-col">
      <header class="flex flex-wrap items-center justify-between gap-3 border-b-4 border-[var(--ink)] p-5">
        <a href="/" class="text-xl font-black uppercase tracking-tighter">
          Spotistats
        </a>
        <nav aria-label="Legal" class="flex flex-wrap items-center gap-4">
          <a href="/privacy" class="nav-link">
            Privacy
          </a>
          <a href="/security" class="nav-link">
            Security
          </a>
        </nav>
      </header>

      {props.children}

      <footer class="border-t-4 border-[var(--ink)] p-5">
        <div class="meta mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-3">
          <span>Created by Oscar Beaumont</span>
          <a href="/" class="underline">
            Back to Spotistats →
          </a>
        </div>
      </footer>
    </div>
  );
}
