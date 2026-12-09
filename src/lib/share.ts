/**
 * The share targets in the Share menu (T34).
 *
 * Every URL is built from the page's absolute share URL, so the menu, the
 * Web Share call and a copied link name the same address. Kept pure so the
 * encoding of a display name with an ampersand or a space is testable.
 */

export type ShareTarget =
  | "x"
  | "bluesky"
  | "threads"
  | "facebook"
  | "reddit"
  | "whatsapp"
  | "email";

const text = (title: string) => encodeURIComponent(title);

export const shareHref = (
  target: ShareTarget,
  url: string,
  title: string,
): string => {
  const link = encodeURIComponent(url);

  switch (target) {
    case "x":
      return `https://x.com/intent/post?text=${text(title)}&url=${link}`;
    case "bluesky":
      return `https://bsky.app/intent/compose?text=${text(`${title} ${url}`)}`;
    case "threads":
      return `https://www.threads.net/intent/post?text=${text(`${title} ${url}`)}`;
    case "facebook":
      return `https://www.facebook.com/sharer/sharer.php?u=${link}`;
    case "reddit":
      return `https://www.reddit.com/submit?url=${link}&title=${text(title)}`;
    case "whatsapp":
      return `https://wa.me/?text=${text(`${title} ${url}`)}`;
    case "email":
      return `mailto:?subject=${text(title)}&body=${text(`${url}\n\n${title}`)}`;
  }
};

/** The label under each icon, in the reference's order. */
export const shareTargets: ReadonlyArray<{
  readonly id: ShareTarget;
  readonly label: string;
}> = [
  { id: "x", label: "Share to X" },
  { id: "bluesky", label: "Bluesky" },
  { id: "threads", label: "Threads" },
  { id: "facebook", label: "Facebook" },
  { id: "reddit", label: "Reddit" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "email", label: "Email" },
];

/** The address a menu shows under its title: no scheme, no trailing slash. */
export const shareDisplayUrl = (url: string): string =>
  url.replace(/^https?:\/\//, "").replace(/\/$/, "");
