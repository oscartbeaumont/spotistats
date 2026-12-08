import {
  Avatar as SdkAvatar,
  AvatarFallback,
  AvatarImage,
} from "@ui-sdk/solid/avatar";

import { initialsFor } from "./initials";

const sizes = {
  sm: "size-8 text-small",
  md: "size-10 text-small",
  lg: "size-16 text-body",
} as const;

/** A rounded avatar that falls back to cobalt initials. */
export function Avatar(props: {
  name: string;
  src?: string | null;
  size?: keyof typeof sizes;
  class?: string;
}) {
  return (
    <SdkAvatar
      class={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-pill bg-cobalt font-semibold text-white ${
        sizes[props.size ?? "md"]
      } ${props.class ?? ""}`}
    >
      {props.src ? <AvatarImage src={props.src} alt={props.name} /> : null}
      <AvatarFallback>
        <span aria-hidden="true">{initialsFor(props.name)}</span>
        <span class="sr-only">{props.name}</span>
      </AvatarFallback>
    </SdkAvatar>
  );
}
