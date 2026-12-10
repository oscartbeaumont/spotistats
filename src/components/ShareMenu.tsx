import {
  createMenuController,
  Menu,
  MenuContent,
  MenuItem,
  MenuItemIcon,
  MenuSeparator,
} from "@ui-sdk/solid/menu";
import { createSignal, For, onSettled, Show } from "solid-js";
import type { JSX } from "@solidjs/web";

import { loadPublicProfileUsername } from "~/client/profile";
import { useSession } from "~/client/session";
import { profilePath } from "~/lib/profile";
import { shareDisplayUrl, shareHref, shareTargets, type ShareTarget } from "~/lib/share";
import { siteUrl } from "~/lib/seo";
import {
  buttonStyles,
  type ButtonSize,
  type ButtonVariant,
} from "~/ui/Button";
import { toast } from "~/ui/Toast";

/**
 * The share menu (T34, DESIGN.md → Share menu).
 *
 * A touch device hands the page to the system sheet, where that is the
 * familiar route. A pointer device opens this anchored menu instead: a desktop
 * browser's system sheet is positioned by the OS, not by the button, so it can
 * hang off the control it was opened from. Copy, the intents and Download all
 * use the same absolute URL, so a shared link and a pasted one agree.
 */

const iconClass = "size-[18px] shrink-0";

function Icon(props: { children: JSX.Element; class?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class={props.class ?? iconClass}
    >
      {props.children}
    </svg>
  );
}

function ShareGlyph() {
  return (
    <Icon>
      <path d="M12 3v12" />
      <path d="m8 7 4-4 4 4" />
      <path d="M5 11v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8" />
    </Icon>
  );
}

function TargetIcon(props: { target: ShareTarget }) {
  switch (props.target) {
    case "x":
      return (
        <Icon>
          <path d="M5 5l14 14" />
          <path d="M19 5 5 19" />
        </Icon>
      );
    case "bluesky":
      return (
        <Icon>
          <path d="M12 12C10 8.5 6.8 6.2 5.3 7.2c-1.3 1-.5 3.2 1.1 4.4 1.2.9 3 1 4.4 1-1.4 0-3.2.1-4.4 1-1.6 1.2-2.4 3.4-1.1 4.4 1.5 1 4.7-1.3 6.7-4.8 2 3.5 5.2 5.8 6.7 4.8 1.3-1 .5-3.2-1.1-4.4-1.2-.9-3-1-4.4-1 1.4 0 3.2-.1 4.4-1 1.6-1.2 2.4-3.4 1.1-4.4-1.5-1-4.7 1.3-6.7 4.8Z" />
        </Icon>
      );
    case "threads":
      return (
        <Icon>
          <path d="M12 20c-4 0-6.5-2.8-6.5-8S8 4 12 4s6.5 2.5 6.5 6.5S16 16 13.5 16 10 14.5 10 12s1.5-4 3.5-4 4 2 4 5.5" />
        </Icon>
      );
    case "facebook":
      return (
        <Icon>
          <path d="M14.5 21v-8h2.8l.4-3h-3.2V8.2c0-.9.3-1.5 1.6-1.5H18V4.1A20 20 0 0 0 15.6 4C13.2 4 11.5 5.5 11.5 8v2H9v3h2.5v8" />
        </Icon>
      );
    case "reddit":
      return (
        <Icon>
          <circle cx="12" cy="13.5" r="6" />
          <path d="M9.5 13.5h.01M14.5 13.5h.01" />
          <path d="M9.8 16c.7.7 1.4 1 2.2 1s1.5-.3 2.2-1" />
          <path d="m12 7.5.8-3 3 1" />
          <circle cx="17.5" cy="5.8" r="1.2" />
          <path d="M6 13.5c-1 0-1.8-.6-1.8-1.6S5 10.3 6 10.3M18 13.5c1 0 1.8-.6 1.8-1.6S19 10.3 18 10.3" />
        </Icon>
      );
    case "whatsapp":
      return (
        <Icon>
          <path d="M20 11.5a8 8 0 0 1-11.8 7L4 20l1.5-4.2A8 8 0 1 1 20 11.5Z" />
          <path d="M9 8.8c.2-.4.5-.4.7-.4h.6c.2 0 .4 0 .5.4l.6 1.4c.1.2 0 .4-.1.6l-.5.6c-.1.1-.2.3-.1.5.3.6 1.3 1.7 2.4 2.2.2.1.4 0 .5-.1l.7-.7c.1-.2.3-.2.5-.1l1.4.7c.2.1.3.2.3.4 0 .5-.2 1.4-.7 1.8-.5.4-1.2.6-2 .4-1.1-.2-2.7-1-4.1-2.3-1.1-1-1.9-2.3-2.1-3.1-.2-.8-.1-1.7.4-2.3Z" />
        </Icon>
      );
    case "email":
      return (
        <Icon>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="m3.5 7 8.5 6 8.5-6" />
        </Icon>
      );
  }
}

function CopyIcon() {
  return (
    <Icon>
      <path d="M10 13a5 5 0 0 0 7.5.5l2.5-2.5a5 5 0 0 0-7-7L11.5 5.5" />
      <path d="M14 11a5 5 0 0 0-7.5-.5L4 13a5 5 0 0 0 7 7l1.5-1.5" />
    </Icon>
  );
}

function DownloadIcon() {
  return (
    <Icon>
      <path d="M12 4v10" />
      <path d="m8 10 4 4 4-4" />
      <path d="M5 19h14" />
    </Icon>
  );
}

/** The Web Share API exists on phones and some desktop browsers. */
const canWebShare = (): boolean =>
  typeof navigator !== "undefined" && typeof navigator.share === "function";

const itemClass =
  "flex h-11 select-none items-center gap-3 rounded-control px-3 text-body text-ink no-underline outline-none data-highlighted:bg-prev";
const itemIconClass = "size-5 shrink-0 text-ink";

export interface ShareMenuProps {
  /** The absolute page URL, copied and shared exactly as it is. */
  readonly url: string;
  readonly title: string;
  /** The signed-in card, for the owner only. Omitted for visitors. */
  readonly downloadUrl?: string;
  readonly downloadName?: string;
  readonly heading?: string;
  readonly class?: string;
  /** Settings can offer the menu while the profile is still private. */
  readonly disabled?: boolean;
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
}

export function ShareMenu(props: ShareMenuProps) {
  const menu = createMenuController();
  const [phone, setPhone] = createSignal(false);
  const [nativeShare, setNativeShare] = createSignal(false);
  let trigger: HTMLButtonElement | undefined;

  // A touch-sized window gets the bottom sheet the design draws; a wider one
  // keeps the anchored panel. "auto" keys on pointer type, which a narrow
  // desktop window can get wrong.
  onSettled(() => {
    const query = window.matchMedia("(max-width: 767px)");
    const sync = () => setPhone(query.matches);

    sync();
    query.addEventListener("change", sync);

    return () => query.removeEventListener("change", sync);
  });

  // The system sheet belongs to a touch device. A desktop with the API still
  // gets our menu, which is anchored to the trigger and therefore cannot land
  // beside it the way the OS sheet can.
  onSettled(() => {
    const coarse = window.matchMedia("(pointer: coarse)");
    const sync = () =>
      setNativeShare(
        canWebShare() && (coarse.matches || navigator.maxTouchPoints > 0),
      );

    sync();
    coarse.addEventListener("change", sync);

    return () => coarse.removeEventListener("change", sync);
  });

  const heading = () => props.heading ?? "Share this profile";

  const openMenu = async (): Promise<void> => {
    if (trigger === undefined) return;

    await menu.open({ anchor: trigger });
  };

  const onShare = async (): Promise<void> => {
    if (!nativeShare()) {
      await openMenu();

      return;
    }

    try {
      await navigator.share({ title: props.title, url: props.url });
    } catch (error) {
      // The person dismissed the system sheet: nothing more to offer. A real
      // failure (no target, insecure context) falls back to the menu.
      if (error instanceof DOMException && error.name === "AbortError") return;

      await openMenu();
    }
  };

  const copyLink = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(props.url);
      toast("Link copied", { description: shareDisplayUrl(props.url) });
    } catch {
      toast("Couldn't copy the link", {
        description: "Select it from the address bar instead.",
      });
    }
  };

  const downloadCard = (): void => {
    if (props.downloadUrl === undefined) return;

    const link = document.createElement("a");

    link.href = props.downloadUrl;
    link.download = props.downloadName ?? "spotistats-card.png";
    // A detached anchor still starts the download; nothing has to be added to
    // the page and then removed.
    link.click();
  };

  const onAction = (value: string): void => {
    if (value === "copy") void copyLink();
    if (value === "download") downloadCard();
  };

  return (
    <>
      <button
        ref={(element) => (trigger = element)}
        type="button"
        disabled={props.disabled}
        class={buttonStyles(
          props.variant ?? "secondary",
          props.size ?? "sm",
          `gap-2 ${props.size === undefined || props.size === "sm" ? "md:h-10" : ""} ${props.class ?? ""}`,
        )}
        onClick={() => void onShare()}
        aria-haspopup={canWebShare() ? undefined : "menu"}
      >
        <ShareGlyph />
        Share
      </button>

      {/* On a phone the same actions present as a bottom sheet; on a pointer
          device they stay the anchored panel the reference draws. */}
      <Menu
        controller={menu}
        presentation={phone() ? "sheet" : "popover"}
        onAction={onAction}
      >
        <MenuContent
          align="end"
          collisionPadding={32}
          class="w-[364px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-tile border border-line bg-surface p-0 text-ink shadow-[0_24px_60px_rgb(18_18_18/0.18)]"
          aria-label={heading()}
        >
          <div class="px-5 pt-4">
            <div class="flex items-center justify-between gap-4">
              <h2 class="text-card-title font-semibold text-ink">{heading()}</h2>
              <button
                type="button"
                aria-label="Close"
                class="touch-target -mr-2 inline-flex size-8 items-center justify-center rounded-control text-mute hover:bg-prev hover:text-ink"
                onClick={() => menu.close()}
              >
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  class="size-4"
                  aria-hidden="true"
                >
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </div>
            <p class="mt-3 truncate rounded-control bg-prev px-3 py-2 font-mono text-[0.75rem] text-mute">
              {shareDisplayUrl(props.url)}
            </p>
          </div>

          <div class="mt-2 px-2 pb-2">
            <MenuItem value="copy" class={itemClass}>
              <MenuItemIcon class={itemIconClass}>
                <CopyIcon />
              </MenuItemIcon>
              <span class="flex-1">Copy link</span>
              <span class="font-mono text-[0.6875rem] text-mute">⌘C</span>
            </MenuItem>

            <For each={shareTargets}>
              {(target) => (
                <MenuItem
                  value={target.id}
                  class={`${itemClass} cursor-pointer`}
                  render={(itemProps) => (
                    <a
                      {...itemProps}
                      href={shareHref(target.id, props.url, props.title)}
                      target="_blank"
                      rel="noopener noreferrer"
                    />
                  )}
                >
                  <MenuItemIcon class={itemIconClass}>
                    <TargetIcon target={target.id} />
                  </MenuItemIcon>
                  <span class="flex-1">{target.label}</span>
                </MenuItem>
              )}
            </For>

            <Show when={props.downloadUrl !== undefined}>
              <MenuSeparator class="my-1 h-px bg-line" />
              <MenuItem value="download" class={itemClass}>
                <MenuItemIcon class={itemIconClass}>
                  <DownloadIcon />
                </MenuItemIcon>
                <span class="flex-1">Download image</span>
                <span class="font-mono text-[0.6875rem] text-mute">PNG</span>
              </MenuItem>
            </Show>
          </div>

          <p class="border-t border-line px-5 py-3 text-small text-mute">
            Anyone with the link can open this page.
          </p>
        </MenuContent>
      </Menu>
    </>
  );
}

/**
 * The owner's Share button on the Overview and in Settings.
 *
 * It needs the profile's public state before it can share anything, so it
 * reads the profile through the shared client cache and renders nothing until
 * a public name exists. A private profile has no page to share; T33 owns the
 * toggle that creates one.
 */
export function OwnerShare(props: { class?: string; heading?: string }) {
  const session = useSession();
  const [username, setUsername] = createSignal<string | null>(null);
  const [displayName, setDisplayName] = createSignal("");

  onSettled(() => {
    const state = session.state();

    if (state.status !== "signed-in") return;

    // The page, the username claim and sharing go live with one flag
    // (ARCHITECTURE §9); a button for a page that 404s would be a dead end.
    if (!state.data.flags.features["feature-public-profiles"]) return;

    setDisplayName(state.data.account.displayName);

    // One shared read for both responsive copies; it resolves to null when
    // there is no public profile to share.
    void loadPublicProfileUsername().then((name) => {
      if (name !== null) setUsername(name);
    });
  });

  return (
    <Show when={username()}>
      {(name) => (
        <ShareMenu
          class={props.class}
          heading={props.heading ?? "Share your profile"}
          url={`${siteUrl}${profilePath(name())}`}
          title={`${displayName()} on Spotistats`}
          downloadUrl="/api/me/card.png"
          downloadName={`spotistats-${name()}.png`}
        />
      )}
    </Show>
  );
}
