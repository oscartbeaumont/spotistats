import { MAX_IMPORT_BATCH } from "~/lib/importLimits";
import type { HistoryPlay } from "~/server/services/model";

import { UnsupportedFormatError, type ParseOptions } from "./format";
import { formatFor } from "./formats";
import type {
  ImportWorkerEvent,
  ImportWorkerRequest,
} from "./protocol";

/**
 * The import parser's Web Worker.
 *
 * The page hands over the `File` and a format, and this side streams it in
 * batches of 2,000. It waits for an acknowledgement after each batch, so a
 * slow upload never lets thousands of normalised plays pile up in the message
 * queue, and a tab closed at any point leaves the page knowing the last batch
 * the server accepted.
 */

const BATCH_SIZE = MAX_IMPORT_BATCH;

/** The Worker global, narrowed to the two members this module uses. */
interface ImportWorkerScope {
  onmessage: ((event: MessageEvent<ImportWorkerRequest>) => void) | null;
  postMessage(message: ImportWorkerEvent): void;
}

// oxlint-disable-next-line quality/no-chained-type-assertions -- the DOM global is wider than the two Worker members this module uses
const scope = self as unknown as ImportWorkerScope;

let running = false;
let cancelled = false;
let controller: AbortController | null = null;
let acknowledge: ((index: number) => void) | null = null;

const send = (event: ImportWorkerEvent) => {
  scope.postMessage(event);
};

/** Resolves when the page says the batch reached the server. */
const waitForAck = (): Promise<number> =>
  new Promise((resolve) => {
    acknowledge = resolve;
  });

const failure = (error: unknown): ImportWorkerEvent => {
  if (error instanceof UnsupportedFormatError) {
    return { type: "failed", error: error.message, headers: error.headers };
  }

  return {
    type: "failed",
    error:
      error instanceof Error
        ? error.message
        : "The file could not be read. Upload it again.",
  };
};

const run = async (request: Extract<ImportWorkerRequest, { type: "start" }>) => {
  running = true;
  cancelled = false;
  controller = new AbortController();

  const format = formatFor(request.kind);

  if (format === null) {
    send({ type: "failed", error: "That file format is not supported." });
    running = false;
    return;
  }

  send({
    type: "detected",
    kind: format.kind,
    fileName: request.file.name,
    size: request.file.size,
  });

  let batchIndex = 0;
  let deliveredBatches = 0;
  let deliveredPlays = 0;
  let pendingSkipped = 0;
  let deliveredSkipped = 0;
  let fraction = 0;
  let lastReported = -1;
  let buffer: HistoryPlay[] = [];

  const bytesRead = () => Math.round(fraction * request.file.size);

  const reportProgress = () => {
    if (fraction === lastReported) return;

    lastReported = fraction;
    send({
      type: "progress",
      bytesRead: bytesRead(),
      bytesTotal: request.file.size,
      plays: deliveredPlays + buffer.length,
    });
  };

  const flush = async () => {
    if (buffer.length === 0) return;

    const index = batchIndex;
    const plays = buffer;

    batchIndex += 1;
    buffer = [];

    if (index < request.resumeFrom) {
      // The server already has this batch; do not send it again.
      pendingSkipped = 0;
      return;
    }

    send({
      type: "batch",
      index,
      plays,
      bytesRead: bytesRead(),
      bytesTotal: request.file.size,
    });

    await waitForAck();

    deliveredBatches += 1;
    deliveredPlays += plays.length;
    deliveredSkipped += pendingSkipped;
    pendingSkipped = 0;
  };

  const options: ParseOptions = {
    mapping: request.mapping,
    signal: controller.signal,
    onSkip: () => {
      pendingSkipped += 1;
    },
    onProgress: (value) => {
      fraction = Math.min(Math.max(value, 0), 1);
      reportProgress();
    },
  };

  try {
    for await (const play of format.parse(request.file, options)) {
      if (cancelled) return;

      buffer.push(play);

      if (buffer.length >= BATCH_SIZE) await flush();
    }

    if (cancelled) return;

    await flush();
    reportProgress();

    // Rows skipped after the last play belong to the tail of the import.
    if (batchIndex > request.resumeFrom) deliveredSkipped += pendingSkipped;

    send({
      type: "done",
      batches: deliveredBatches,
      plays: deliveredPlays,
      skipped: deliveredSkipped,
    });
  } catch (error) {
    if (cancelled) return;

    send(failure(error));
  } finally {
    running = false;
    controller = null;
    acknowledge = null;
  }
};

scope.onmessage = (event) => {
  const message = event.data;

  if (message.type === "start") {
    if (running) {
      send({ type: "failed", error: "An import is already running." });
      return;
    }

    void run(message);
    return;
  }

  if (message.type === "ack") {
    const resolve = acknowledge;

    acknowledge = null;
    resolve?.(message.index);
    return;
  }

  cancelled = true;
  controller?.abort();

  const resolve = acknowledge;

  acknowledge = null;
  resolve?.(-1);
};
