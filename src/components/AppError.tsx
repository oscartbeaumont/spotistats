import { createSignal, onCleanup, onSettled, Show } from "solid-js";

import { captureError, isUpstreamOutage } from "~/client/analytics";
import { errorMessage, stackWithoutPaths } from "~/lib/errors";
import { Alert } from "~/ui/Alert";
import { Button, buttonStyles } from "~/ui/Button";

function ErrorPage(props: {
  eyebrow: string;
  message: string;
  action?: { label: string; onClick: () => void };
  link?: { label: string; href: string };
}) {
  return (
    <main class="mx-auto w-full max-w-[1440px] px-page py-12">
      <p class="text-small font-semibold uppercase tracking-[0.18em] text-mute">
        {props.eyebrow}
      </p>
      <p class="mt-3 max-w-[58ch] text-body text-mute">{props.message}</p>
      {props.link && (
        <a href={props.link.href} class={`${buttonStyles("secondary")} mt-6`}>
          {props.link.label}
        </a>
      )}
      {props.action && (
        <Button class="mt-6" onClick={props.action.onClick}>
          {props.action.label}
        </Button>
      )}
    </main>
  );
}

/** The crash page, with the copyable error and the recovery actions. */
function SystemErrorPage(props: {
  message: string;
  details: string | null;
  copied: boolean;
  onRetry: () => void;
  onCopy: () => void;
}) {
  return (
    <main class="mx-auto w-full max-w-[1440px] px-page py-12">
      <p class="text-small font-semibold uppercase tracking-[0.18em] text-mute">
        System error
      </p>
      <p class="mt-3 max-w-[58ch] text-body text-mute">
        Try{" "}
        <a class="font-semibold underline" href="/signin">
          signing in again
        </a>{" "}
        or{" "}
        <a
          class="font-semibold underline"
          target="_blank"
          rel="noopener"
          href="https://github.com/oscartbeaumont/spotistats/issues/new"
        >
          report this issue
        </a>
        . Include the details below.
      </p>
      {/* The sentence is enough for most people; the stack is for a report
          and stays one click away. */}
      <Alert tone="info" class="mt-4 max-w-3xl">
        <p class="break-words text-small">{props.message}</p>
        <Show when={props.details}>
          {(details) => (
            <details class="mt-3">
              <summary class="cursor-pointer text-small font-semibold">
                Show details
              </summary>
              <pre class="mt-2 overflow-auto whitespace-pre-wrap break-words text-xs">
                {details()}
              </pre>
            </details>
          )}
        </Show>
      </Alert>
      <div class="mt-4 flex flex-wrap gap-3">
        <Button onClick={props.onRetry}>Retry</Button>
        <Button onClick={props.onCopy}>
          {props.copied ? "Copied" : "Copy error"}
        </Button>
      </div>
    </main>
  );
}

/** The route error boundary: the page failed, not the whole app. */
export function AppError(props: { error?: unknown; reset?: () => void }) {
  const [copied, setCopied] = createSignal(false);
  let copiedTimer: number | undefined;

  onCleanup(() => {
    if (copiedTimer !== undefined) window.clearTimeout(copiedTimer);
  });

  onSettled(() => {
    if (props.error !== undefined) captureError(props.error);
  });

  const retry = () => (props.reset ? props.reset() : window.location.reload());

  const message = () => errorMessage(props.error);
  const details = () => stackWithoutPaths(props.error);

  /** What the copy button puts on the clipboard: message and clean stack. */
  const errorText = () => {
    const stack = details();

    return stack === null ? message() : `${message()}\n\n${stack}`;
  };

  const copyError = async () => {
    try {
      await navigator.clipboard.writeText(errorText());
      setCopied(true);
      copiedTimer = window.setTimeout(() => setCopied(false), 1500);
    } catch (error) {
      console.error("Failed to copy error", error);
    }
  };

  if (isUpstreamOutage(props.error)) {
    return (
      <ErrorPage
        eyebrow="Temporarily unavailable"
        message="A music service is not answering right now. This is on their side, so try again in a moment."
        action={{ label: "Try again", onClick: retry }}
      />
    );
  }

  return (
    <SystemErrorPage
      message={message()}
      details={details()}
      copied={copied()}
      onRetry={retry}
      onCopy={() => void copyError()}
    />
  );
}
