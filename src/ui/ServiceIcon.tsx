import type { ServiceId } from "~/api";

import { serviceLabel } from "./services";

const sizes = {
  xs: "size-4",
  sm: "size-6",
  md: "size-10",
} as const;

const glyphSizes = {
  xs: "size-2",
  sm: "size-3",
  md: "size-5",
} as const;

/**
 * A neutral music-note glyph in a circle, never a streaming service's own mark.
 * The service name is text beside it; this only labels the source for a screen
 * reader.
 */
export function ServiceIcon(props: {
  service: ServiceId;
  size?: keyof typeof sizes;
  /**
   * `ink` inverts on a dark card, `bare` drops the circle entirely, and
   * `solid` is the filled black circle the landing page uses to mark a live
   * service.
   */
  tone?: "quiet" | "ink" | "bare" | "solid";
  class?: string;
}) {
  const size = () => props.size ?? "md";

  return (
    <span
      role="img"
      aria-label={serviceLabel(props.service)}
      class={`inline-flex shrink-0 items-center justify-center rounded-pill ${
        sizes[size()]
      } ${
        props.tone === "ink"
          ? "bg-white/10 text-white"
          : props.tone === "bare"
            ? "text-current"
            : props.tone === "solid"
              ? "bg-ink text-white"
            : "bg-prev text-ink"
      } ${props.class ?? ""}`}
    >
      <svg
        class={glyphSizes[size()]}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <path d="M9 18V5l12-2v13" />
        <circle cx="6" cy="18" r="3" />
        <circle cx="18" cy="16" r="3" />
      </svg>
    </span>
  );
}
