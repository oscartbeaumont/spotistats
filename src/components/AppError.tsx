import { createSignal, onCleanup, onSettled } from "solid-js";

import {
  captureError,
  isSessionExpiredError,
  isUpstreamOutage,
} from "~/client/analytics";
import { isUnreachableError } from "~/client/spotify";
import { errorMessage } from "~/lib/errors";
import { Alert } from "~/ui/Alert";
import { Button, buttonClass } from "~/ui/Button";

function ErrorPage(props: {
  eyebrow: string;
  message: string;
  action?: { label: string; onClick: () => void };
  link?: { label: string; href: string };
}) {
  return (
    <main class="page app-main max-w-3xl">
      <div class="eyebrow mb-3">{props.eyebrow}</div>
      <p class="prose mb-6">{props.message}</p>
      {props.link && (
        <a href={props.link.href} class={buttonClass("outline")}>
          {props.link.label}
        </a>
      )}
      {props.action && (
        <Button onClick={props.action.onClick}>{props.action.label}</Button>
      )}
    </main>
  );
}

/** The crash page, with the copyable error and the recovery actions. */
function SystemErrorPage(props: {
  errorText: string;
  copied: boolean;
  onRetry: () => void;
  onCopy: () => void;
}) {
  return (
    <main class="page app-main max-w-3xl">
      <div class="eyebrow mb-3">System error</div>
      <p class="prose mb-6">
        Try{" "}
        <a class="font-bold underline" href="/login">
          logging in again
        </a>{" "}
        or{" "}
        <a
          class="font-bold underline"
          target="_blank"
          rel="noopener"
          href="https://github.com/oscartbeaumont/spotistats/issues/new"
        >
          report this issue
        </a>
        . Include the details below.
      </p>
      <Alert tone="info" class="mb-4">
        <pre class="overflow-auto whitespace-pre-wrap break-words text-xs">
          {props.errorText}
        </pre>
      </Alert>
      <div class="flex flex-wrap gap-3">
        <Button onClick={props.onRetry}>Retry</Button>
        <Button onClick={props.onCopy}>
          {props.copied ? "Copied" : "Copy error"}
        </Button>
      </div>
    </main>
  );
}

export function AppError(props: { error?: unknown; reset?: () => void }) {
  const [copied, setCopied] = createSignal(false);
  let copiedTimer: number | undefined;
  onCleanup(() => {
    if (copiedTimer !== undefined) window.clearTimeout(copiedTimer);
  });
  onSettled(() => {
    if (props.error !== undefined) captureError(props.error);
  });

  const sessionExpired = () => isSessionExpiredError(props.error);
  const upstreamOutage = () => isUpstreamOutage(props.error);
  const unreachable = () => isUnreachableError(props.error);
  const retry = () => (props.reset ? props.reset() : window.location.reload());

  const errorText = () => {
    if (props.error instanceof Error) {
      return `${props.error.message}\n\n${props.error.stack ?? ""}`;
    }

    return errorMessage(props.error);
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

  if (sessionExpired()) {
    return (
      <ErrorPage
        eyebrow="Session expired"
        message="Your Spotify session ended. Log in again to pick up where you left off."
        link={{ label: "Log in", href: "/login" }}
      />
    );
  }

  if (upstreamOutage()) {
    return (
      <ErrorPage
        eyebrow="Temporarily unavailable"
        message="Spotify is not answering right now. This is on Spotify's side, so try again in a moment."
        action={{ label: "Try again", onClick: retry }}
      />
    );
  }

  if (unreachable()) {
    return (
      <ErrorPage
        eyebrow="Could not reach Spotify"
        message="Check your connection, then try again."
        action={{ label: "Try again", onClick: retry }}
      />
    );
  }

  return (
    <SystemErrorPage
      errorText={errorText()}
      copied={copied()}
      onRetry={retry}
      onCopy={() => void copyError()}
    />
  );
}
