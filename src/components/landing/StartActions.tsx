import { Show } from "solid-js";

import type { ServiceId } from "~/api";
import { useSession } from "~/client/session";
import { ctaLabel } from "~/lib/landing";
import { buttonStyles } from "~/ui/Button";

import { ArrowRightIcon } from "./Icons";
import { SignInDialog } from "./SignInDialog";

/**
 * The phone row shares one line between the two buttons, so the size's 24px
 * inset would wrap every label; 16px keeps them on one line at 393px. From
 * 640px the pair is a wrapping row again and the size's own inset returns.
 */
const narrow = "max-sm:px-4";

/**
 * The two primary calls to action.
 *
 * Both open the same sign-in dialog, named for the service when Spotify is the
 * only one live ("Connect Spotify") and "Get started" when there is a choice.
 * The sample account is always one click away. A signed-in visitor gets a
 * link to their overview instead of a second sign-in.
 */
export function StartActions(props: {
  enabled: readonly ServiceId[];
  /** `paper` on the page, `cobalt` on the final cobalt tile. */
  tone?: "paper" | "cobalt";
  /** Off on the sample page, where the link would point at itself. */
  sampleLink?: boolean;
  class?: string;
}) {
  const session = useSession();
  const tone = () => props.tone ?? "paper";
  const label = () => ctaLabel(props.enabled);
  const primaryClass = () =>
    buttonStyles(tone() === "cobalt" ? "inverse" : "primary", "lg", narrow);
  const secondaryClass = () =>
    buttonStyles(
      tone() === "cobalt" ? "inverse-outline" : "secondary",
      "lg",
      narrow,
    );

  return (
    // On a phone the pair shares one row, the primary wider than the sample, so
    // both fit above the mosaic; from 640px they return to a wrapping row of
    // their own sizes. The tracks may shrink past their labels' minimum, or
    // 200% text would make the row wider than the phone instead of wrapping.
    <div
      class={`grid grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] items-stretch gap-2.5 sm:flex sm:flex-row sm:flex-wrap sm:items-center sm:gap-3 ${props.class ?? ""}`}
    >
      <Show
        when={session.signedIn()}
        fallback={
          <SignInDialog
            enabled={props.enabled}
            trigger={(triggerProps) => (
              <button {...triggerProps} type="button" class={primaryClass()}>
                {label()}
                <ArrowRightIcon class="size-4" />
              </button>
            )}
          />
        }
      >
        <a href="/overview" class={primaryClass()}>
          <span class="hidden md:inline">Open your overview</span>
          {/* The shorter label keeps the arrow on the same line in the
              narrower phone column. */}
          <span class="md:hidden">Your overview</span>
          <ArrowRightIcon class="size-4" />
        </a>
      </Show>

      <Show when={props.sampleLink ?? true}>
        <a href="/overview?sample=1" class={secondaryClass()}>
          <span class="hidden md:inline">Try without an account</span>
          <span class="md:hidden">Try the demo</span>
        </a>
      </Show>
    </div>
  );
}
