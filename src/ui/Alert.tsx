import type { JSX } from "@solidjs/web";

export type AlertTone = "info" | "warn" | "danger" | "success";

/** The palette pairing for each tone: a quiet fill and its readable ink. */
const tones: Record<AlertTone, string> = {
  info: "border-line bg-prev/50 text-ink",
  warn: "border-butter bg-butter/40 text-ink",
  danger: "border-down/30 bg-down-bg text-down",
  success: "border-up/30 bg-up-bg text-up",
};

/** A full-width notice, used for outcomes, failures and warnings. */
export function Alert(props: {
  tone?: AlertTone;
  title?: string;
  role?: "alert" | "status";
  class?: string;
  children?: JSX.Element;
}) {
  const tone = () => props.tone ?? "info";

  return (
    <div
      role={props.role ?? (tone() === "danger" ? "alert" : "status")}
      class={`rounded-control border px-4 py-3 text-small ${tones[tone()]}${props.class ? ` ${props.class}` : ""}`}
    >
      {props.title && <p class="font-semibold">{props.title}</p>}
      <div class={props.title ? "mt-1" : undefined}>{props.children}</div>
    </div>
  );
}
