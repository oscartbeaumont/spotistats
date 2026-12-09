import { Schema } from "effect";

/**
 * Reading failures from Workflows and Durable Object RPC (T37).
 *
 * The platform rejects with plain values rather than the repository's declared
 * errors, so both migration workflows share one way of turning them into a
 * message the admin report can quote.
 */

/**
 * A failure inside a migration step. The platform's rejections are opaque, so
 * every converted failure carries the message the admin report quotes.
 */
export class MigrationFailure extends Schema.TaggedError<
  MigrationFailure,
  { readonly brand: unique symbol }
>()("MigrationFailure", {
  message: Schema.String,
}) {}

interface FailureFields {
  readonly message?: unknown;
  readonly _tag?: unknown;
}

const isFailure = (value: unknown): value is FailureFields =>
  typeof value === "object" && value !== null;

export const describeFailure = (cause: unknown): string => {
  if (cause instanceof Error) return cause.message;

  if (isFailure(cause)) {
    const tag = typeof cause._tag === "string" ? cause._tag : null;
    const message =
      typeof cause.message === "string" ? cause.message : null;

    return message ?? tag ?? "unknown failure";
  }

  return String(cause);
};

/**
 * A Workflow instance id that already exists is the expected outcome of a
 * retried start: the previous attempt created it and the run keeps going.
 */
export const isWorkflowAlreadyExists = (cause: unknown): boolean =>
  /already exists/i.test(describeFailure(cause));
