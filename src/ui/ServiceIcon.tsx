import type { ServiceId } from "~/api";

import { serviceLabel } from "./services";

const sizes = {
  sm: "size-6",
  md: "size-10",
} as const;

const glyphSizes = {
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
  /** On an ink card the circle inverts. */
  tone?: "quiet" | "ink";
  class?: string;
}) {
  const size = () => props.size ?? "md";

  return (
    <span
      role="img"
      aria-label={serviceLabel(props.service)}
      class={`inline-flex shrink-0 items-center justify-center rounded-pill ${
        sizes[size()]
      } ${props.tone === "ink" ? "bg-white/10 text-white" : "bg-prev text-ink"} ${
        props.class ?? ""
      }`}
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
