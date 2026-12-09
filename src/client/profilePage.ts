import { getRequestEvent } from "@solidjs/web";
import { Option, Schema } from "effect";

import { PublicProfile } from "~/api";

/**
 * The public profile a page was rendered with.
 *
 * `/@name` is server-rendered so a social crawler sees the right meta tags and
 * a visitor sees the numbers on the first byte. The middleware resolves the
 * view before the render, the document embeds it, and the browser hydrates
 * from the same value. A miss is `{ view: null }`: the page then draws the
 * 404 page, which the server also stamps with a 404 status.
 */

export const publicProfileElementId = "ss-profile";

export type PublicProfileSnapshot = {
  readonly view: PublicProfile | null;
};

const decode = Schema.decodeUnknownOption(PublicProfile);

const templateSeparator = "\u2028";
const paragraphSeparator = "\u2029";

function fromValue(value: unknown): PublicProfileSnapshot {
  if (value === null || value === undefined) return { view: null };

  return { view: Option.getOrNull(decode(value)) };
}

/**
 * The snapshot for this request: the middleware's value on the server, the
 * embedded script in the browser. Null means "not a public profile request"
 * (another page, or a render without middleware), which the profile page
 * treats the same as a miss.
 */
export function readPublicProfileSnapshot(): PublicProfileSnapshot | null {
  if (typeof window === "undefined") {
    try {
      const locals = getRequestEvent()?.locals;
      const value: unknown = locals?.["profile"];

      if (value === undefined) return null;

      return fromValue(value);
    } catch {
      return null;
    }
  }

  const element = document.getElementById(publicProfileElementId);

  if (element === null || (element.textContent ?? "") === "") return null;

  try {
    // The document holds the view itself, not the snapshot envelope: an empty
    // script means "not a profile page", and `null` means a miss.
    return fromValue(JSON.parse(element.textContent ?? "null"));
  } catch {
    return null;
  }
}

/**
 * Serializes the snapshot for the document.
 *
 * `<` is escaped so a display name containing `</script>` cannot close the
 * element, and the Unicode line separators are escaped because JSON.parse
 * accepts them but HTML parsers may not.
 */
export function serializePublicProfile(
  snapshot: PublicProfileSnapshot | null,
): string {
  if (snapshot === null) return "";

  return JSON.stringify(snapshot.view)
    .replaceAll("<", String.raw`\u003c`)
    .replaceAll(templateSeparator, String.raw`\u2028`)
    .replaceAll(paragraphSeparator, String.raw`\u2029`);
}
