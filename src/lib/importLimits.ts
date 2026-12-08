/**
 * The most plays one import batch may carry.
 *
 * It is a contract value, not a tuning knob: the Worker batches to it, the
 * endpoint schema rejects anything above it, and a Durable Object call is
 * sized by it. Keeping it in `src/lib` lets the parser Worker use the number
 * without importing the Effect-based HTTP contract.
 */
export const MAX_IMPORT_BATCH = 2_000;
