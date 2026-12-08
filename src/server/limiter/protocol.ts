import type { AcquireResult } from "./bucket";

/**
 * What the limiter Durable Object answers.
 *
 * An instance addressed by something other than a service id is reported as
 * data rather than thrown: Durable Object RPC has no typed error channel, so a
 * thrown error would reach the client as an opaque rejection string.
 */

export interface UnknownService {
  readonly kind: "unknown-service";
  readonly name: string;
}

export type AcquireReply = AcquireResult | UnknownService;

export type ReportReply =
  | { readonly kind: "reported" }
  | UnknownService;