import type { CsvMapping, ImportKind } from "~/api/imports";
import type { HistoryPlay } from "~/server/services/model";

/**
 * What the parser Worker and the page say to each other.
 *
 * The Worker only normalises and batches; the page owns the session, the job
 * and the retry policy. One batch is in flight at a time: the page acknowledges
 * it after the server has accepted it, which is both the backpressure that
 * keeps memory flat and the point at which a resume can restart.
 */

export interface StartImport {
  readonly type: "start";
  readonly file: File;
  /** Chosen by the page after detection, so the Worker does not guess again. */
  readonly kind: ImportKind;
  readonly mapping?: CsvMapping;
  /** The first batch to send; earlier ones were acknowledged before a reload. */
  readonly resumeFrom: number;
}

export interface AckImport {
  readonly type: "ack";
  readonly index: number;
}

export interface CancelImport {
  readonly type: "cancel";
}

export type ImportWorkerRequest = StartImport | AckImport | CancelImport;

export type ImportWorkerEvent =
  | {
      readonly type: "detected";
      readonly kind: ImportKind;
      readonly fileName: string;
      readonly size: number;
    }
  | {
      readonly type: "progress";
      readonly bytesRead: number;
      readonly bytesTotal: number;
      readonly plays: number;
    }
  | {
      readonly type: "batch";
      readonly index: number;
      readonly plays: readonly HistoryPlay[];
      readonly bytesRead: number;
      readonly bytesTotal: number;
    }
  | {
      readonly type: "done";
      readonly batches: number;
      readonly plays: number;
      readonly skipped: number;
    }
  | {
      readonly type: "failed";
      readonly error: string;
      readonly headers?: readonly string[];
    };

/** The Worker surface the orchestrator needs, so a test can stand in for it. */
export interface ImportWorkerLike {
  onmessage: ((event: MessageEvent<ImportWorkerEvent>) => void) | null;
  postMessage(message: ImportWorkerRequest): void;
  terminate(): void;
}
