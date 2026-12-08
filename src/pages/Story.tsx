import { buttonStyles } from "~/ui/Button";

/**
 * The listening story (T35 owns the full-page viewer).
 *
 * It keeps the full-viewport route working: the shell steps out of the way and
 * the viewer draws its own chrome.
 */
export default function StoryPage() {
  return (
    <main class="grid min-h-dvh place-items-center bg-ink px-page py-16 text-center text-white">
      <div class="max-w-[46ch]">
        <p class="text-small font-semibold uppercase tracking-[0.18em] text-white/60">
          Your listening story
        </p>
        <h1 class="mt-4 text-h2">Eight slides, once a month.</h1>
        <p class="mt-4 text-body text-white/70">
          The story viewer arrives with T35. It plays your months back as cards:
          time, top artist, top track, hours, streak and the busiest day.
        </p>
        <a href="/" class={`${buttonStyles("secondary", "md")} mt-8`}>
          Back to Spotistats
        </a>
      </div>
    </main>
  );
}
