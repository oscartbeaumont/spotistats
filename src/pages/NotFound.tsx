import { buttonStyles } from "~/ui/Button";

/** The 404. It is public, so it works with or without a session. */
export default function NotFoundPage() {
  return (
    <main class="mx-auto w-full max-w-[1440px] px-page py-16 md:py-24">
      <p class="text-small font-semibold uppercase tracking-[0.18em] text-mute">
        Error 404
      </p>
      <h1 class="mt-3 text-display text-ink">Not found</h1>
      <p class="mt-4 max-w-[46ch] text-body text-mute">
        The page you are looking for does not exist. It may have moved with the
        rebuild.
      </p>
      <div class="mt-8 flex flex-wrap gap-3">
        <a href="/" class={buttonStyles("primary")}>
          Back to Spotistats
        </a>
        <a href="/signin" class={buttonStyles("secondary")}>
          Sign in
        </a>
      </div>
    </main>
  );
}
