import type { JSX } from "@solidjs/web";

/**
 * The landing page's line icons: geometric strokes on the 24px grid, drawn in
 * `currentColor` so a card's tone decides the ink. They are decoration beside a
 * label, so every call site marks them `aria-hidden`.
 */

type IconProps = { class?: string };

function Svg(props: IconProps & { children: JSX.Element }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      class={props.class ?? "size-5"}
    >
      {props.children}
    </svg>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-4"}>
      <path d="m5 12.5 4.2 4.2L19 6.8" />
    </Svg>
  );
}

export function ArrowRightIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-4"}>
      <path d="M4 12h15" />
      <path d="m13 5 7 7-7 7" />
    </Svg>
  );
}

export function ShieldIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-5"}>
      <path d="M12 3 5 6v5.5c0 4.2 2.9 7.9 7 9.5 4.1-1.6 7-5.3 7-9.5V6z" />
      <path d="m9 12 2.2 2.2L15.5 10" />
    </Svg>
  );
}

export function TrashIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-5"}>
      <path d="M4 7h16" />
      <path d="M9 7V4.8A.8.8 0 0 1 9.8 4h4.4a.8.8 0 0 1 .8.8V7" />
      <path d="M6.5 7 7.4 20a1 1 0 0 0 1 .9h7.2a1 1 0 0 0 1-.9L17.5 7" />
      <path d="M10 11v5.5M14 11v5.5" />
    </Svg>
  );
}

export function DownloadIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-5"}>
      <path d="M12 4v11" />
      <path d="m7 10.5 5 5 5-5" />
      <path d="M5 20h14" />
    </Svg>
  );
}

/**
 * Spotify's mark: the brand green disc with three black sound bars, drawn
 * inline so the sign-in option is recognisable without shipping an image.
 */
export function SpotifyMark(props: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      class={props.class ?? "size-5"}
    >
      <circle cx="12" cy="12" r="12" fill="#1DB954" />
      <g fill="none" stroke="#121212" stroke-linecap="round">
        <path d="M5.9 9.2c3.7-1.1 8.4-.8 12.2 1.1" stroke-width="2.1" />
        <path d="M6.6 12.4c3-.9 6.8-.7 10.1.9" stroke-width="2" />
        <path d="M7.3 15.5c2.4-.7 5.4-.5 8 .7" stroke-width="1.9" />
      </g>
    </svg>
  );
}

export function CodeIcon(props: IconProps) {
  return (
    <Svg class={props.class ?? "size-5"}>
      <path d="m8.5 8-4 4 4 4" />
      <path d="m15.5 8 4 4-4 4" />
      <path d="m13.5 5-3 14" />
    </Svg>
  );
}
