import type { JSX } from "@solidjs/web";

export type AlertTone = "info" | "warn" | "danger" | "success";

/** A full-width notice, used for outcomes, failures and warnings. */
export function Alert(props: {
  tone?: AlertTone;
  title?: string;
  role?: "alert" | "status";
  class?: string;
  children?: JSX.Element;
}) {
  return (
    <div
      role={props.role ?? (props.tone === "danger" ? "alert" : "status")}
      class={`alert alert-${props.tone ?? "info"}${props.class ? ` ${props.class}` : ""}`}
    >
      {props.title && <p class="alert-title">{props.title}</p>}
      {props.children}
    </div>
  );
}
