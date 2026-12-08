import { For } from "solid-js";

import { buttonStyles } from "~/ui/Button";
import { Card } from "~/ui/Card";

interface LibrarySection {
  readonly title: string;
  readonly body: string;
  readonly href: string;
  readonly label: string;
  readonly primary?: boolean;
}

const sections: ReadonlyArray<LibrarySection> = [
  {
    title: "Transfer",
    body: "Move playlists, liked songs and saved albums between the services you have connected.",
    href: "/library/transfer",
    label: "Start a transfer",
    primary: true,
  },
  {
    title: "Back up a service",
    body: "A zip of every playlist and saved track, ready to restore later.",
    href: "/library/transfer",
    label: "Choose a service",
  },
  {
    title: "Restore",
    body: "Upload a Spotistats archive and send it to any connected service.",
    href: "/library/transfer",
    label: "Upload a file",
  },
  {
    title: "Import history",
    body: "Spotify extended history, Apple Music activity, YouTube Takeout and CSV files.",
    href: "/settings/data",
    label: "Import a file",
  },
  {
    title: "Export your plays",
    body: "Every play, as JSON or CSV. Yours to keep, no expiry.",
    href: "/settings/data",
    label: "Export",
  },
] as const;

/** Library (T31 and T32 own the full page). */
export default function LibraryPage() {
  return (
    <main class="mx-auto w-full max-w-[1440px] px-page py-8 md:py-10">
      <p class="text-small font-semibold uppercase tracking-[0.18em] text-mute">
        Library
      </p>
      <h1 class="mt-2 text-h2 text-ink">Keep it, move it, take it with you.</h1>
      <p class="mt-3 max-w-[62ch] text-body text-mute">
        Everything we have kept for you, and everything you can do with it. The
        full hub arrives with the library rebuild.
      </p>

      <div class="mt-8 grid gap-gap md:grid-cols-2 xl:grid-cols-3">
        <For each={sections}>
          {(section) => (
            <Card title={section.title}>
              <p class="text-body text-mute">{section.body}</p>
              <a
                href={section.href}
                class={`${buttonStyles(section.primary ? "primary" : "secondary", "sm")} mt-4`}
              >
                {section.label}
              </a>
            </Card>
          )}
        </For>
      </div>
    </main>
  );
}
