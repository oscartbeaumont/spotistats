import { Show } from "solid-js";

import type { ServiceId } from "~/api";
import { useSession } from "~/client/session";
import { ctaLabel } from "~/lib/landing";
import { buttonStyles } from "~/ui/Button";

import { ArrowRightIcon } from "./Icons";
import { SignInDialog } from "./SignInDialog";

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
    buttonStyles(tone() === "cobalt" ? "inverse" : "primary", "lg");

  return (
    <div
      class={`flex flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-center ${props.class ?? ""}`}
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
          Open your overview
          <ArrowRightIcon class="size-4" />
        </a>
      </Show>

      <Show when={props.sampleLink ?? true}>
        <a
          href="/overview?sample=1"
          class={buttonStyles(
            tone() === "cobalt" ? "inverse-outline" : "secondary",
            "lg",
          )}
        >
          Try without an account
        </a>
      </Show>
    </div>
  );
}
