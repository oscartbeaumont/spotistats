import { Effect, Option, Schema } from "effect";
import { layer as fetchHttpClientLayer } from "effect/http/FetchHttpClient";
import { HttpApiClient } from "effect/http-api";
import { createStore } from "solid-js";

import { Api } from "~/api";
import {
  JobSocketMessage,
  type JobItem,
  type JobSnapshot,
  type JobStatus,
} from "~/api/jobs";
import { errorMessage } from "~/lib/errors";
import { applyJobEvent, initialJobSnapshot } from "~/lib/jobs";

/**
 * A job's live progress in a Solid store.
 *
 * `GET /api/jobs/:id` is the snapshot, and the WebSocket is the stream after
 * it. When the socket cannot open (a proxy, a sleeping device, a deploy) the
 * subscription falls back to polling the snapshot every two seconds, and it
 * keeps retrying the socket with exponential backoff. The UI never has to know
 * which transport is currently in use.
 */

export type JobConnection = "connecting" | "live" | "polling" | "closed";

export interface LiveJobState {
  readonly connection: JobConnection;
  readonly snapshot: JobSnapshot | null;
  /** The most recent items, capped so a huge transfer cannot grow unbounded. */
  readonly items: readonly JobItem[];
  readonly error: string | null;
}

export const initialLiveJobState = (): LiveJobState => ({
  connection: "connecting",
  snapshot: null,
  items: [],
  error: null,
});

/** The live item list is a tail, not the full paged history. */
const maxLiveItems = 500;

/** Backoff between socket attempts: 1s, 2s, 4s … up to 30s. */
export const reconnectDelayMs = (attempt: number, cap = 30_000): number =>
  Math.min(1_000 * 2 ** Math.max(0, attempt - 1), cap);

/** Decodes one socket frame, returning null for anything unrecognised. */
export function decodeSocketMessage(data: unknown): JobSocketMessage | null {
  if (typeof data !== "string") return null;

  try {
    return Option.getOrNull(
      Schema.decodeUnknownOption(JobSocketMessage)(JSON.parse(data)),
    );
  } catch {
    return null;
  }
}

/**
 * Applies one socket frame to the state.
 *
 * Pure so the reconnect/polling edge cases can be tested without a browser.
 * A snapshot replaces the state outright; events fold into it through the same
 * `applyEvent` the server uses, so both sides derive the same snapshot.
 */
export function applySocketMessage(
  state: LiveJobState,
  message: JobSocketMessage,
  now = Date.now(),
): LiveJobState {
  if (message.type === "snapshot") {
    return { ...state, snapshot: message.snapshot, error: null };
  }

  const current = state.snapshot ?? initialJobSnapshot(now);
  const snapshot = applyJobEvent(current, message, now);

  if (message.type !== "item") return { ...state, snapshot };

  return {
    ...state,
    snapshot,
    items: [...state.items, message.item].slice(-maxLiveItems),
  };
}

/**
 * A polling answer: the D1 row's status plus the hub's last snapshot.
 *
 * The row is authoritative for status, because a cancel can reach D1 while
 * the hub is unreachable. Progress stays the snapshot's.
 */
export interface PolledJob {
  readonly status: JobStatus;
  readonly snapshot: JobSnapshot | null;
}

/** Applies the row's status to a snapshot that may have missed a cancel. */
export const mergePolledStatus = (
  snapshot: JobSnapshot,
  status: JobStatus,
): JobSnapshot =>
  snapshot.status === status ? snapshot : { ...snapshot, status };

/** The socket-side surface, so a test can stand in for `WebSocket`. */
export interface LiveSocket {
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
}

export interface SubscribeJobOptions {
  /** The worker's origin; defaults to the current page's. */
  readonly baseUrl?: string;
  /** Injected in tests. */
  readonly socketFactory?: (url: string) => LiveSocket;
  /** Injected in tests; defaults to the shared HTTP API client. */
  readonly fetchJob?: (id: string) => Promise<PolledJob>;
  readonly pollIntervalMs?: number;
}

export interface JobSubscription {
  readonly state: LiveJobState;
  close(): void;
}

const socketUrl = (id: string, baseUrl: string | undefined): string => {
  const origin =
    baseUrl ??
    (typeof window === "undefined"
      ? "http://localhost"
      : window.location.origin);
  const url = new URL(`/api/jobs/${encodeURIComponent(id)}/live`, origin);

  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

  return url.toString();
};

/** The live socket's first frame is a snapshot, so no separate fetch is needed. */
const browserSocket = (url: string): LiveSocket => new WebSocket(url);

const snapshotClient = () => {
  const baseUrl =
    typeof window === "undefined"
      ? "http://localhost"
      : window.location.origin;

  return Effect.runSync(
    HttpApiClient.make(Api, { baseUrl }).pipe(
      Effect.provide(fetchHttpClientLayer),
    ),
  );
};

const fetchJobState = async (id: string): Promise<PolledJob> => {
  const record = await Effect.runPromise(
    snapshotClient().jobs.get({ params: { id } }),
  );

  return { status: record.status, snapshot: record.progress };
};

export function subscribeJob(
  id: string,
  options: SubscribeJobOptions = {},
): JobSubscription {
  const [state, setState] = createStore<LiveJobState>(initialLiveJobState());
  const pollIntervalMs = options.pollIntervalMs ?? 2_000;
  const createSocket = options.socketFactory ?? browserSocket;
  const readJob = options.fetchJob ?? fetchJobState;

  let socket: LiveSocket | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let closed = false;

  const stopPolling = () => {
    if (pollTimer === null) return;

    clearInterval(pollTimer);
    pollTimer = null;
  };

  const poll = async () => {
    try {
      const fetched = await readJob(id);

      if (closed) return;

      setState((current) => {
        const snapshot = fetched.snapshot ?? current.snapshot;

        if (snapshot === null) return { ...current, error: null };

        return {
          ...current,
          snapshot: mergePolledStatus(snapshot, fetched.status),
          error: null,
        };
      });
    } catch (error) {
      if (closed) return;

      setState((current) => ({ ...current, error: errorMessage(error) }));
    }
  };

  const startPolling = () => {
    if (closed || pollTimer !== null) return;

    setState((current) => ({ ...current, connection: "polling" }));
    void poll();
    pollTimer = setInterval(() => void poll(), pollIntervalMs);
  };

  const scheduleReconnect = () => {
    if (closed || retryTimer !== null) return;

    attempt += 1;

    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, reconnectDelayMs(attempt));
  };

  const connect = () => {
    if (closed) return;

    setState((current) => ({ ...current, connection: "connecting" }));

    let next: LiveSocket;

    try {
      next = createSocket(socketUrl(id, options.baseUrl));
    } catch (error) {
      setState((current) => ({ ...current, error: errorMessage(error) }));
      startPolling();
      scheduleReconnect();

      return;
    }

    socket = next;

    next.onopen = () => {
      if (closed) return;

      attempt = 0;
      stopPolling();
      setState((current) => ({ ...current, connection: "live", error: null }));
    };

    next.onmessage = (event) => {
      if (closed) return;

      const message = decodeSocketMessage(event.data);

      if (message === null) return;

      setState((current) => applySocketMessage(current, message));
    };

    next.onerror = () => {
      // A failed handshake is followed by `close`, which owns the fallback.
    };

    next.onclose = () => {
      if (closed) return;

      socket = null;
      startPolling();
      scheduleReconnect();
    };
  };

  if (typeof window === "undefined") {
    setState((current) => ({ ...current, connection: "closed" }));
  } else {
    connect();
  }

  return {
    get state() {
      return state;
    },
    close() {
      closed = true;
      stopPolling();

      if (retryTimer !== null) clearTimeout(retryTimer);
      retryTimer = null;

      socket?.close();
      socket = null;

      setState((current) => ({ ...current, connection: "closed" }));
    },
  };
}
