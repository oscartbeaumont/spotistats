import type { JSX } from "@solidjs/web";

/** The title row every authenticated page shares. */
export function PageHeader(props: {
  title: string;
  eyebrow?: string;
  actions?: JSX.Element;
  hints?: JSX.Element;
}) {
  return (
    <>
      <div class="mb-8 border-b-4 border-[var(--ink)] pb-4">
        <div class="flex flex-wrap items-center justify-between gap-4">
          <div class="flex flex-wrap items-baseline gap-6">
            <h1 class="text-2xl font-black uppercase tracking-tight">
              {props.title}
            </h1>
            {props.eyebrow && <span class="eyebrow">{props.eyebrow}</span>}
          </div>
          {props.actions && (
            <div class="flex flex-wrap items-center gap-2">{props.actions}</div>
          )}
        </div>
      </div>
      {props.hints && (
        <div class="meta mb-6 flex flex-wrap gap-x-4 gap-y-1">
          {props.hints}
        </div>
      )}
    </>
  );
}
