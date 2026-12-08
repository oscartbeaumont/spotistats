import { Title } from "@solidjs/meta";
import { For, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import type { ServiceId } from "~/api";
import { staggerStyle } from "~/lib/motion";
import { Avatar } from "~/ui/Avatar";
import { Bars } from "~/ui/Bars";
import { Button } from "~/ui/Button";
import { Card } from "~/ui/Card";
import { Dialog, DialogContent, DialogTrigger } from "~/ui/Dialog";
import { Delta } from "~/ui/Delta";
import { LogoGlyph, LogoLockup } from "~/ui/Logo";
import { ProgressBar } from "~/ui/ProgressBar";
import { Segmented } from "~/ui/Segmented";
import { ServiceIcon } from "~/ui/ServiceIcon";
import { Sheet } from "~/ui/Sheet";
import { CardSkeleton, Skeleton } from "~/ui/Skeleton";
import { Sparkline } from "~/ui/Sparkline";
import { Switch } from "~/ui/Switch";
import { TextField } from "~/ui/TextField";
import { Tile } from "~/ui/Tile";
import { toast } from "~/ui/Toast";

const daily = [22, 31, 48, 36, 52, 61, 44, 38, 55, 72, 58, 49, 66, 81, 62, 54, 70, 47, 59, 76, 52, 64, 88, 57, 69, 51, 74, 63, 46, 71];
const previousDaily = [18, 27, 41, 33, 46, 54, 39, 42, 48, 65, 51, 44, 58, 70, 55, 49, 61, 43, 52, 67, 47, 57, 74, 50, 60, 46, 64, 55, 41, 62];
const spark = [12, 18, 16, 24, 31, 28, 22, 35, 41, 33, 39, 47, 44, 52, 58, 49, 56, 63, 71, 66];

/** Stands in for a linked-service avatar; the app never ships sample photos. */
const samplePhoto =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FF6B4A"/><stop offset="1" stop-color="#CBB8FF"/></linearGradient></defs><rect width="64" height="64" fill="url(#g)"/></svg>',
  );

const services: readonly ServiceId[] = [
  "spotify",
  "apple-music",
  "youtube-music",
  "lastfm",
  "soundcloud",
];

/* The five ranges the Overview reference shows on a phone. A page that adds a
   Custom option gets the control's own horizontal scroll once the row no longer
   fits. */
const rangeOptions = [
  { value: "week", label: "Week" },
  { value: "month", label: "30 days" },
  { value: "sixMonths", label: "6 months" },
  { value: "year", label: "Year" },
  { value: "all", label: "All time" },
] as const;

/** A section heading inside the gallery, not a card title. */
function Section(props: {
  title: string;
  note?: string;
  children: JSX.Element;
  class?: string;
}) {
  return (
    <section class={`grid min-w-0 gap-3 ${props.class ?? ""}`}>
      <div class="flex flex-wrap items-baseline justify-between gap-2 px-1">
        <h2 class="text-card-title font-semibold">{props.title}</h2>
        <Show when={props.note}>
          <p class="font-mono text-mono-data text-mute">{props.note}</p>
        </Show>
      </div>
      {props.children}
    </section>
  );
}

export default function UiPage() {
  return (
    <main class="min-h-dvh bg-paper px-page py-10 text-ink">
      <Title>Design system · Spotistats</Title>
      <div class="mx-auto flex max-w-[1440px] flex-col gap-10">
        <header class="flex flex-wrap items-end justify-between gap-6">
          <div>
            <LogoLockup size={40} />
            <h1 class="mt-8 text-headline">Design system</h1>
            <p class="mt-3 max-w-[52ch] text-body text-mute">
              Every component, every state, drawn from DESIGN.md. The gallery
              itself is development only and is not part of the app.
            </p>
          </div>
          <p class="font-mono text-mono-data text-mute">/__ui · dev only</p>
        </header>

        <Section title="Logo" note="glyph, tile, mono, lockup">
          <Card>
            <div class="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
              <div class="flex flex-wrap items-end gap-4">
                <LogoGlyph size={16} tile />
                <LogoGlyph size={32} tile />
                <LogoGlyph size={52} tile />
                <LogoGlyph size={64} />
              </div>
              <div class="flex flex-wrap items-center gap-4">
                <span class="text-ink">
                  <LogoGlyph size={32} mono />
                </span>
                <span class="rounded-control bg-ink p-3 text-white">
                  <LogoGlyph size={32} mono />
                </span>
                <span class="text-mute">
                  <LogoGlyph size={20} mono />
                </span>
              </div>
              <span class="inline-flex rounded-tile bg-paper p-4">
                <LogoLockup size={40} tone="paper" />
              </span>
              <span class="inline-flex rounded-tile bg-ink p-4">
                <LogoLockup size={40} tone="ink" />
              </span>
            </div>
          </Card>
        </Section>

        <Section title="Type scale" note="display to mono data">
          <Card class="space-y-5 overflow-hidden">
            <p class="text-display">Aa</p>
            <p class="text-headline">Aa</p>
            <p class="text-h2">Aa</p>
            <p class="text-tile-value">1,734</p>
            <p class="text-card-title font-semibold">Card title, 15</p>
            <p class="text-body">Body text, 15 — the size most sentences use.</p>
            <p class="text-small text-mute">Small text, 13 — labels and secondary copy.</p>
            <p class="font-mono text-mono-data">Monospaced data, 12 · +12.4%</p>
          </Card>
        </Section>

        <Section title="Buttons" note="primary · secondary · ghost · danger · loading · disabled">
          <Card>
            <div class="flex flex-wrap items-center gap-3">
              <Button variant="primary">Play your month</Button>
              <Button variant="secondary">Export</Button>
              <Button variant="ghost">Cancel</Button>
              <Button variant="danger">Delete account</Button>
            </div>
            <div class="mt-4 flex flex-wrap items-center gap-3">
              <Button variant="primary" size="sm">Small</Button>
              <Button variant="primary" size="md">Medium</Button>
              <Button variant="primary" size="lg">Large</Button>
              <Button variant="secondary" loading>Loading</Button>
              <Button variant="secondary" disabled>Disabled</Button>
            </div>
          </Card>
        </Section>

        <Section title="Segmented" note="range control">
          {/* On the page rather than in a card, as the range control sits in the
              app: it is the width it gets there, which is what decides whether
              six options fit a phone. */}
          <div class="flex min-w-0 flex-wrap items-center gap-4">
            <Segmented options={rangeOptions} defaultValue="month" label="Range" />
            <Segmented
              options={[{ value: "one", label: "One" }, { value: "two", label: "Two" }]}
              defaultValue="one"
              label="Disabled example"
              disabled
            />
          </div>
        </Section>

        <Section title="Delta" note="up · down · flat · on colour">
          <Card>
            <div class="flex flex-wrap items-center gap-3">
              <Delta value="+12.4%" direction="up" label="12.4% more than the previous 30 days" />
              <Delta value="−3.0%" direction="down" label="3% fewer than the previous 30 days" />
              <Delta value="0%" direction="flat" label="No change" />
              <Delta value="42 plays" direction="flat" />
            </div>
            <div class="mt-4 w-fit max-w-full rounded-tile bg-cobalt p-4 text-white">
              <span class="text-small font-medium">On a cobalt tile</span>
              <div class="mt-2 flex flex-wrap gap-3">
                <Delta value="+8.1%" direction="up" label="8.1% more" tone="on-color" />
                <Delta value="−3.0%" direction="down" label="3% fewer" tone="on-color" />
              </div>
            </div>
          </Card>
        </Section>

        <Section title="Tiles" note="cobalt · coral · lilac · butter">
          <div class="tile-grid">
            <Tile
              tone="cobalt"
              label="Listens"
              value="1,734"
              sub="about 8 a day"
              delta={{ value: "+12.4%", direction: "up", label: "12.4% more than the previous 30 days" }}
              bars={daily}
            />
            <Tile
              tone="coral"
              label="Listening time"
              value="83.9h"
              sub="3m per track"
              delta={{ value: "+8.1%", direction: "up", label: "8.1% more than the previous 30 days" }}
              bars={previousDaily}
              highlight={22}
            />
            <Tile
              tone="lilac"
              label="Artists"
              value="96"
              sub="412 tracks"
              delta={{ value: "−3.0%", direction: "down", label: "3% fewer than the previous 30 days" }}
              bars={spark}
            />
            <Tile
              tone="butter"
              label="Streak"
              value="12 days"
              sub="since 26 Nov"
              delta={{ value: "best 31", direction: "flat", label: "Best streak is 31 days" }}
              bars={spark}
              highlight={18}
            />
          </div>
        </Section>

        <Section title="Cards" note="title row, action, flush">
          <div class="grid gap-gap lg:grid-cols-2">
            <Card title="Daily listens" action="This period · Previous">
              <Bars
                values={daily}
                previous={previousDaily}
                highlight={21}
                height={140}
                label="Listens per day for the last 30 days"
              />
            </Card>
            <Card title="Top artists" action="All time →">
              <ul class="grid gap-3 text-body">
                <For each={["Low Season", "Mira Vale", "Northbound"]}>
                  {(name, index) => (
                    <li class="flex items-center justify-between gap-3">
                      <span>{name}</span>
                      <span class="font-mono text-mono-data text-mute">{61 - index() * 8}</span>
                    </li>
                  )}
                </For>
              </ul>
            </Card>
            <a href="/" class="min-w-0 no-underline">
              <Card interactive title="Interactive card" action="Open →" class="h-full">
                <p class="text-small text-mute">
                  A card that acts like a link lifts 2px on hover. A plain card
                  stays still.
                </p>
              </Card>
            </a>
            <Card title="Flush card" flush class="lg:col-span-2">
              <p class="p-pad pt-0 text-small text-mute">
                A card with `flush` removes its own padding so a table or list
                can run to the edge.
              </p>
            </Card>
          </div>
        </Section>

        <Section title="Bars and sparklines" note="single series, paired, highlight">
          <div class="grid gap-gap lg:grid-cols-2">
            <Card title="Paired, 30 days">
              <Bars values={daily} previous={previousDaily} height={160} label="Paired bars" />
            </Card>
            <Card title="Single series, highlighted">
              <Bars values={spark} height={160} highlight={17} tone="ink" label="Single bars" />
            </Card>
          </div>
          <Card title="Sparkline">
            <div class="flex flex-wrap items-end gap-8">
              <div class="w-64 text-cobalt">
                <Sparkline values={spark} />
              </div>
              <div class="w-64 text-ink">
                <Sparkline values={daily} highlight={9} />
              </div>
              <div class="w-64 text-black">
                <div class="rounded-tile bg-cobalt p-4 text-white">
                  <Sparkline values={spark} />
                </div>
              </div>
            </div>
          </Card>
        </Section>

        <Section title="Avatar and services" note="fallback, sizes, neutral glyphs">
          <div class="grid gap-gap lg:grid-cols-2">
            <Card title="Avatar">
              <div class="flex flex-wrap items-center gap-4">
                <Avatar name="Dana Lopez" size="sm" />
                <Avatar name="Dana Lopez" />
                <Avatar name="Dana Lopez" size="lg" />
                <Avatar name="Dana Lopez" src={samplePhoto} size="lg" />
                <Avatar name="Prince" />
              </div>
            </Card>
            <Card title="Service icons">
              <div class="flex flex-wrap items-center gap-4">
                <For each={services}>{(service) => <ServiceIcon service={service} />}</For>
              </div>
              <div class="mt-4 flex flex-wrap items-center gap-4">
                <For each={services}>{(service) => <ServiceIcon service={service} size="sm" />}</For>
              </div>
              <div class="mt-4 inline-flex items-center gap-4 rounded-tile bg-ink p-4">
                <For each={services.slice(0, 2)}>
                  {(service) => <ServiceIcon service={service} tone="ink" />}
                </For>
              </div>
            </Card>
          </div>
        </Section>

        <Section title="Loading" note="skeleton shapes">
          <div class="grid gap-gap lg:grid-cols-3">
            <Card title="Text">
              <Skeleton variant="text" lines={4} />
            </Card>
            <Card title="Block and circle">
              <div class="flex items-center gap-4">
                <Skeleton variant="circle" class="size-12" />
                <Skeleton class="h-12 flex-1" />
              </div>
              <Skeleton class="mt-4 h-24" />
            </Card>
            <CardSkeleton />
          </div>
        </Section>

        <Section title="Progress" note="determinate, empty, full, indeterminate">
          <Card>
            <div class="grid gap-5">
              <ProgressBar value={62} label="Transfer progress" />
              <ProgressBar value={0} label="Nothing written yet" />
              <ProgressBar value={100} label="Complete" tone="cobalt" />
              <ProgressBar value={null} label="Waiting for the server" />
            </div>
          </Card>
        </Section>

        <Section title="Form controls" note="text field, switch">
          <div class="grid gap-gap lg:grid-cols-2">
            <Card title="Text field">
              <div class="grid gap-5">
                <TextField label="Display name" name="displayName" placeholder="Dana Lopez" />
                <TextField
                  label="Username"
                  name="username"
                  defaultValue="danalopez"
                  description="3 to 20 characters: a-z, 0-9, _ and ."
                />
                <TextField
                  label="Email"
                  name="email"
                  type="email"
                  error="Enter an email address so we can reach you."
                />
                <TextField label="Locked" name="locked" defaultValue="Not editable" disabled />
              </div>
            </Card>
            <Card title="Switch">
              <div class="grid gap-6">
                <Switch label="History sync" description="Write plays into your stats." defaultChecked />
                <Switch label="Public profile" description="Off: your link returns 404." />
                <Switch label="Disabled" disabled />
              </div>
            </Card>
          </div>
        </Section>

        <Section title="Overlays" note="dialog, sheet, toast">
          <Card>
            <div class="flex flex-wrap items-center gap-3">
              <Dialog>
                <DialogTrigger>Open dialog</DialogTrigger>
                <DialogContent
                  title="Disconnect Spotify?"
                  description="You have 1,734 plays from Spotify. Choose what happens to them."
                  footer={
                    <>
                      <Button variant="secondary">Cancel</Button>
                      <Button variant="danger">Disconnect Spotify</Button>
                    </>
                  }
                >
                  <div class="grid gap-3">
                    <label class="flex items-start gap-3 rounded-control border-2 border-ink p-4 text-body">
                      <input type="radio" name="disconnect" checked class="mt-1 size-5 shrink-0 accent-cobalt" />
                      <span>
                        <span class="font-semibold">Keep history from Spotify</span>
                        <span class="mt-1 block text-small text-mute">
                          1,734 plays stay in your account. Charts, totals and your
                          public page keep them.
                        </span>
                      </span>
                    </label>
                    <label class="flex items-start gap-3 rounded-control border border-line p-4 text-body">
                      <input type="radio" name="disconnect" class="mt-1 size-5 shrink-0 accent-cobalt" />
                      <span>
                        <span class="font-semibold text-down">Also delete 1,734 plays</span>
                        <span class="mt-1 block text-small text-down">
                          Removes them from every total and chart. This cannot be undone.
                        </span>
                      </span>
                    </label>
                  </div>
                </DialogContent>
              </Dialog>

              <Sheet trigger="Open sheet" title="More options" description="Choose a candidate or skip this track.">
                <div class="grid gap-2">
                  <Button variant="secondary">Search manually</Button>
                  <Button variant="secondary">Skip track</Button>
                  <Button variant="ghost">Close</Button>
                </div>
              </Sheet>

              <Button variant="secondary" onClick={() => toast("Link copied", { description: "spotistats.otbeaumont.me/@danalopez" })}>
                Show toast
              </Button>
              <Button
                variant="secondary"
                onClick={() =>
                  toast.error("Import stopped", { description: "The file could not be read as a Spotify export." })
                }
              >
                Show error toast
              </Button>
            </div>
          </Card>
        </Section>

        <Section title="Entrance motion" note="staggered .enter, reduced motion aware">
          <div class="grid gap-gap md:grid-cols-3">
            <For each={["Tiles", "Charts", "Lists"]}>
              {(label, index) => (
                <div
                  class="enter rounded-tile bg-surface p-pad shadow-sm"
                  style={staggerStyle(index())}
                >
                  <p class="text-card-title font-semibold">{label}</p>
                  <p class="mt-1 text-small text-mute">
                    Enters after the section before it.
                  </p>
                </div>
              )}
            </For>
          </div>
        </Section>
      </div>
    </main>
  );
}
