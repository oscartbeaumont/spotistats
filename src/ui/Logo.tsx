import { Show } from "solid-js";

/** The three-part mark from DESIGN.md → Logo, drawn on its 100×100 grid. */
function Glyph(props: { mono?: boolean }) {
  return (
    <svg viewBox="0 0 100 100" class="block h-full w-full" aria-hidden="true">
      <rect
        transform="translate(14 52)"
        width="12"
        height="22"
        rx="6"
        fill={props.mono ? "currentColor" : "var(--color-coral)"}
      />
      <rect
        transform="translate(31 38)"
        width="12"
        height="36"
        rx="6"
        fill={props.mono ? "currentColor" : "var(--color-butter)"}
      />
      <path
        transform="translate(50 26)"
        d="M0 4.364c0-3.346 3.167-5.382 5.7-3.709l30.4 19.636c2.533 1.673 2.533 5.745 0 7.418l-30.4 19.636c-2.533 1.673-5.7-.363-5.7-3.709z"
        fill={props.mono ? "currentColor" : "var(--color-cobalt)"}
      />
    </svg>
  );
}

/**
 * The mark on its own. `tile` puts it on the paper rounded square that reads
 * on light and dark browser tabs; `mono` draws the whole mark in the current
 * text colour.
 */
export function LogoGlyph(props: {
  size?: number;
  tile?: boolean;
  mono?: boolean;
  class?: string;
}) {
  const size = () => props.size ?? 32;

  return (
    <Show
      when={props.tile}
      fallback={
        <span
          class={`inline-block shrink-0 ${props.class ?? ""}`}
          style={{ width: `${size()}px`, height: `${size()}px` }}
        >
          <Glyph mono={props.mono} />
        </span>
      }
    >
      <span
        class={`grid shrink-0 place-items-center rounded-[22%] bg-paper ${props.class ?? ""}`}
        style={{ width: `${size()}px`, height: `${size()}px` }}
      >
        <span class="block" style={{ width: "89%", height: "89%" }}>
          <Glyph mono={props.mono} />
        </span>
      </span>
    </Show>
  );
}

/** The wordmark on its own, for screens whose design is type-only. */
export function LogoWordmark(props: { size?: number; class?: string }) {
  const size = () => props.size ?? 34;

  return (
    <span
      class={`font-sans font-bold text-ink ${props.class ?? ""}`}
      style={{
        "font-size": `${size() * 0.73}px`,
        "letter-spacing": "-0.037em",
        "line-height": "1",
      }}
    >
      Spotistats
    </span>
  );
}

/**
 * The lockup: a tiled glyph and the wordmark as live text, so it stays crisp
 * and follows the theme rather than being an image.
 */
export function LogoLockup(props: {
  /** The tile's size; the wordmark scales with it. */
  size?: number;
  tone?: "paper" | "ink";
  class?: string;
}) {
  const size = () => props.size ?? 52;
  const ink = () => props.tone === "ink";

  return (
    <span class={`inline-flex items-center ${props.class ?? ""}`} style={{ gap: `${size() * 0.27}px` }}>
      <span
        class={`grid shrink-0 place-items-center rounded-[22%] ${ink() ? "bg-paper" : "bg-surface"}`}
        style={{ width: `${size()}px`, height: `${size()}px` }}
      >
        <span class="block" style={{ width: "89%", height: "89%" }}>
          <Glyph />
        </span>
      </span>
      <span
        class={`font-sans font-bold ${ink() ? "text-paper" : "text-ink"}`}
        style={{
          "font-size": `${size() * 0.73}px`,
          "letter-spacing": "-0.037em",
          "line-height": "1",
        }}
      >
        Spotistats
      </span>
    </span>
  );
}
