import { createSignal, Show } from "solid-js";

import { connectAppleMusicPromise } from "~/client/apple/musickit";
import { Button, buttonStyles } from "~/ui/Button";
import { Card } from "~/ui/Card";
import { ServiceIcon } from "~/ui/ServiceIcon";

import {
  appleConnectStage,
  appleFailureMessage,
  appleOAuthHref,
  appleStageCopy,
  appleSubscriptionNote,
  type AppleConnectStage,
} from "./appleFlow";

/**
 * The two-step Apple Music connection (T28, ARCHITECTURE §5).
 *
 * Step one is the ordinary Sign in with Apple OAuth hop, which creates or
 * links the identity. Step two loads MusicKit and mints the Music User Token,
 * because Apple splits "who you are" from "may this app read your music".
 *
 * The component is told which steps remain: the session view does not expose
 * the encrypted Music User Token, so its owner (Settings → Connections, or the
 * sign-in screen after Apple returns) passes what it knows.
 */
export function AppleConnect(props: {
  /** Whether a session cookie resolved; step one then links instead of signing in. */
  signedIn: boolean;
  /** Whether the Apple Music identity is already on this account. */
  linked?: boolean;
  /** Whether the Music User Token is stored, so the library is readable. */
  musicKitAuthorised?: boolean;
  /** Where the OAuth callback should return; the page that renders this card. */
  returnTo?: string;
  /** Called with MusicKit's storefront after a successful authorisation. */
  onConnected?: (storefront: string) => void;
}) {
  const [working, setWorking] = createSignal(false);
  const [failure, setFailure] = createSignal<string | null>(null);
  const [connected, setConnected] = createSignal<string | null>(null);

  const stage = (): AppleConnectStage =>
    appleConnectStage({
      signedIn: props.signedIn,
      linked: props.linked ?? false,
      musicKitAuthorised: props.musicKitAuthorised ?? false,
    });

  const connectedNow = () => connected() !== null;

  const authorise = async () => {
    if (working()) return;

    setWorking(true);
    setFailure(null);

    try {
      const result = await connectAppleMusicPromise();

      setConnected(result.storefront);
      props.onConnected?.(result.storefront);
    } catch (error) {
      setFailure(appleFailureMessage(error));
    } finally {
      setWorking(false);
    }
  };

  const copy = () => appleStageCopy(stage());
  const showSignIn = () => stage() === "sign-in";
  const showAuthorise = () => stage() !== "sign-in" || connectedNow();

  return (
    <Card
      title={
        <span class="inline-flex items-center gap-2">
          <ServiceIcon service="apple-music" size="sm" />
          Apple Music
        </span>
      }
      action={
        <span
          class={
            stage() === "connected" || connectedNow()
              ? "rounded-pill bg-up-bg px-2.5 py-1 text-small font-semibold text-up"
              : "rounded-pill bg-prev px-2.5 py-1 text-small text-mute"
          }
        >
          {stage() === "connected" || connectedNow()
            ? "Connected"
            : "Two steps"}
        </span>
      }
    >
      <p class="text-body text-mute">{appleSubscriptionNote}</p>

      <ol class="mt-4 space-y-4">
        <li class="flex gap-3">
          <StepMarker done={!showSignIn()} number="1" />
          <div class="min-w-0 flex-1">
            <p class="text-body font-semibold text-ink">Sign in with Apple</p>
            <Show
              when={showSignIn()}
              fallback={
                <p class="text-small text-mute">
                  Signed in. Apple knows which account this is.
                </p>
              }
            >
              <a
                href={appleOAuthHref(props.signedIn, props.returnTo ?? "/settings/connections")}
                class={buttonStyles("secondary", "md", "mt-2")}
              >
                {copy().action}
              </a>
            </Show>
          </div>
        </li>

        <li class="flex gap-3">
          <StepMarker done={stage() === "connected" || connectedNow()} number="2" />
          <div class="min-w-0 flex-1">
            <p class="text-body font-semibold text-ink">Authorise Apple Music</p>
            <Show
              when={showAuthorise()}
              fallback={
                <p class="text-small text-mute">
                  Available once step one is done.
                </p>
              }
            >
              <Show
                when={stage() !== "connected" && !connectedNow()}
                fallback={
                  <p class="text-small text-mute">
                    MusicKit is authorised{connected() === null ? "." : " for " + connected() + "."}
                  </p>
                }
              >
                <p class="text-small text-mute">
                  This opens Apple's permission sheet. Nothing is written to
                  your library.
                </p>
                <Button
                  variant="primary"
                  size="md"
                  class="mt-2"
                  loading={working()}
                  onClick={() => void authorise()}
                >
                  {working() ? "Waiting for Apple…" : copy().action}
                </Button>
              </Show>
            </Show>
          </div>
        </li>
      </ol>

      <Show when={failure()}>
        {(message) => (
          <div
            role="alert"
            class="mt-4 rounded-control bg-down-bg p-3 text-small text-down"
          >
            {message()}
          </div>
        )}
      </Show>
    </Card>
  );
}

/** A numbered circle that becomes a tick once that step is done. */
function StepMarker(props: { number: string; done: boolean }) {
  return (
    <span
      aria-hidden="true"
      class={
        "grid size-6 shrink-0 place-items-center rounded-pill text-small font-semibold " +
        (props.done ? "bg-up-bg text-up" : "bg-prev text-ink")
      }
    >
      {props.done ? "✓" : props.number}
    </span>
  );
}
