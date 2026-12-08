import { createEffect, createSignal, onSettled, Show } from "solid-js";

import {
  announcementDismissedKey,
  announcementPath,
  announcementToShow,
  readAnnouncementBody,
} from "~/lib/announcement";
import { Button } from "~/ui/Button";

function readDismissed(): string | null {
  try {
    return localStorage.getItem(announcementDismissedKey);
  } catch {
    // Storage can be blocked; the banner then shows again next visit.
    return null;
  }
}

/**
 * The rebuild announcement.
 *
 * `ANNOUNCEMENT` is a Worker var, so the middleware publishes it and this
 * banner reads it after the first render (see `~/lib/announcement`). Both the
 * server render and the first client render leave the banner out, so hydration
 * never sees two shapes.
 *
 * The bar sits in the flow rather than over the page: at 200% text on a phone a
 * fixed bar would cover most of the screen, and an announcement must never
 * block the page it is announcing from.
 */
export function Announcement(props: { offsetForFixedHeader?: boolean }) {
  const [text, setText] = createSignal("");

  onSettled(() => {
    void (async () => {
      try {
        const response = await fetch(announcementPath, {
          headers: { Accept: "application/json" },
        });

        if (!response.ok) return;

        const published = readAnnouncementBody(await response.json());

        if (published !== null) {
          setText(announcementToShow(published, readDismissed()));
        }
      } catch {
        // A failed request hides the banner; it is an announcement, not a page
        // feature worth surfacing an error for.
      }
    })();
  });

  // The signed-in pages pad themselves for the fixed header. While the bar is
  // above them in the flow it already clears the header, so that padding would
  // only leave a hole under the bar.
  createEffect(
    () => text() !== "",
    (shown) => {
      if (typeof document === "undefined") return;

      document.documentElement.toggleAttribute("data-announcement", shown);
    },
  );

  const dismiss = () => {
    try {
      localStorage.setItem(announcementDismissedKey, text());
    } catch {
      // Storage can be full or blocked; the dismissal still holds this visit.
    }

    setText("");
  };

  return (
    <Show when={text() !== ""}>
      <div class={props.offsetForFixedHeader ? "sm:pt-[6.5rem]" : undefined}>
        <aside
          aria-label="Announcement"
          class="border-b-4 border-[var(--ink)] bg-[var(--green)] text-[var(--ink)]"
        >
          <div class="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-x-4 gap-y-2 p-4">
            <p class="prose m-0 min-w-0 grow basis-64 font-bold text-[var(--ink)]">
              {text()}
            </p>
            <Button variant="outline" onClick={dismiss}>
              Dismiss
            </Button>
          </div>
        </aside>
      </div>
    </Show>
  );
}