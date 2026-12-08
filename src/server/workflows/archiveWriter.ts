/**
 * Writing an archive as a gzipped stream (T21, ARCHITECTURE §7.3).
 *
 * A library can be far larger than a Worker's memory, so the backup never
 * builds the JSON document as one string: the archive builder writes text as
 * it reads the library, `CompressionStream('gzip')` compresses each chunk, and
 * the sink stores the bytes. R2's multipart upload keeps the stored object
 * streaming too, with at most one part buffered.
 */

/** Where the compressed bytes end up. */
export interface ByteSink {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(reason?: unknown): Promise<void>;
}

/** The archive builder's view of the sink: text in, gzip out. */
export interface ArchiveTextWriter {
  write(text: string): Promise<void>;
  finish(): Promise<void>;
  abort(reason?: unknown): Promise<void>;
}

const pump = async (
  readable: ReadableStream<Uint8Array>,
  sink: ByteSink,
): Promise<void> => {
  const reader = readable.getReader();

  try {
    for (;;) {
      const { done, value } = await reader.read();

      if (done) break;

      await sink.write(value);
    }
  } finally {
    reader.releaseLock();
  }

  await sink.close();
};

/**
 * Compresses text into the sink.
 *
 * `finish` closes the compression stream and waits for the last bytes to
 * reach the sink; `abort` tears both halves down, so a failed Workflow attempt
 * leaves no half-written multipart upload behind.
 */
export const gzipTextWriter = (sink: ByteSink): ArchiveTextWriter => {
  const encoder = new TextEncoder();
  const compression = new CompressionStream("gzip");
  const input = compression.writable.getWriter();
  const pumped = pump(compression.readable, sink);
  let settled = false;

  return {
    write: async (text) => {
      if (settled) throw new Error("The archive writer is already closed.");

      await input.write(encoder.encode(text));
    },
    finish: async () => {
      if (settled) return;

      settled = true;
      await input.close();
      await pumped;
    },
    abort: async (reason) => {
      if (settled) return;

      settled = true;

      try {
        await input.abort(reason);
      } catch {
        // The stream may already have failed; the pump's error is the real one.
      }

      try {
        await pumped;
      } catch {
        // Aborting is best effort; the sink is aborted below either way.
      }

      await sink.abort(reason);
    },
  };
};

/** The smallest R2 multipart part except the last; R2 rejects smaller ones. */
export const r2PartSize = 5 * 1024 * 1024;

/**
 * Stores the gzip stream as an R2 multipart object.
 *
 * Parts are uploaded as they fill, so memory stays near `r2PartSize` no matter
 * how big the library is. Only the final part may be short.
 */
export const r2MultipartSink = (
  bucket: R2Bucket,
  key: string,
  contentType = "application/gzip",
): ByteSink & { readonly size: () => number } => {
  let upload: R2MultipartUpload | null = null;
  const uploaded: R2UploadedPart[] = [];
  const pending: Uint8Array[] = [];
  let pendingLength = 0;
  let partNumber = 1;
  let size = 0;

  const ensureUpload = async (): Promise<R2MultipartUpload> => {
    upload ??= await bucket.createMultipartUpload(key, {
      httpMetadata: { contentType },
    });

    return upload;
  };

  /** Removes exactly `count` bytes from the front of the pending buffer. */
  const take = (count: number): Uint8Array => {
    const out = new Uint8Array(count);
    let offset = 0;
    let remaining = count;

    while (remaining > 0) {
      const head = pending[0];

      if (head === undefined) break;

      const used = Math.min(remaining, head.length);

      out.set(head.subarray(0, used), offset);
      offset += used;
      remaining -= used;

      if (used === head.length) {
        pending.shift();
      } else {
        pending[0] = head.subarray(used);
      }
    }

    pendingLength -= count;

    return out;
  };

  const uploadPart = async (bytes: Uint8Array): Promise<void> => {
    const multipart = await ensureUpload();
    const part = await multipart.uploadPart(partNumber, bytes);

    uploaded.push({ partNumber, etag: part.etag });
    partNumber += 1;
  };

  const flushFullParts = async (): Promise<void> => {
    while (pendingLength >= r2PartSize) {
      await uploadPart(take(r2PartSize));
    }
  };

  return {
    write: async (chunk) => {
      pending.push(chunk);
      pendingLength += chunk.length;
      size += chunk.length;

      await flushFullParts();
    },
    close: async () => {
      await ensureUpload();

      if (pendingLength > 0) {
        await uploadPart(take(pendingLength));
      }

      await (upload as R2MultipartUpload).complete(uploaded);
    },
    abort: async () => {
      const current = upload;

      upload = null;

      if (current !== null) {
        try {
          await current.abort();
        } catch {
          // A failed abort leaves an incomplete upload R2 expires on its own.
        }
      }
    },
    size: () => size,
  };
};

/** Collects the bytes in memory; for tests and small archives only. */
export const memorySink = (): ByteSink & {
  readonly bytes: () => Uint8Array;
  readonly size: () => number;
} => {
  const chunks: Uint8Array[] = [];
  let size = 0;

  return {
    write: async (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
    },
    close: async () => {},
    abort: async () => {},
    bytes: () => {
      const out = new Uint8Array(size);
      let offset = 0;

      for (const chunk of chunks) {
        out.set(chunk, offset);
        offset += chunk.length;
      }

      return out;
    },
    size: () => size,
  };
};

export type GunzipResult =
  | { readonly kind: "ok"; readonly bytes: Uint8Array }
  | { readonly kind: "too-large" };

/**
 * Gunzips bytes without letting a compressed bomb exhaust the Worker.
 *
 * A gzip file can expand thousands of times, so the reader stops as soon as
 * the decompressed size passes `maxBytes`; the caller answers 413 rather than
 * buffering whatever the file claims to contain.
 */
export const gunzipWithin = async (
  bytes: Uint8Array,
  maxBytes: number,
): Promise<GunzipResult> => {
  const stream = new Blob([bytes as BlobPart]).stream();
  const decompressed = stream.pipeThrough(new DecompressionStream("gzip"));
  const chunks: Uint8Array[] = [];
  const reader = decompressed.getReader();
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) break;

    total += value.length;

    if (total > maxBytes) {
      await reader.cancel();
      return { kind: "too-large" };
    }

    chunks.push(value);
  }

  const out = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }

  return { kind: "ok", bytes: out };
};

/** Gunzips bytes; the tests use it to read what the backup wrote. */
export const gunzip = async (bytes: Uint8Array): Promise<Uint8Array> => {
  const result = await gunzipWithin(bytes, Number.MAX_SAFE_INTEGER);

  return result.kind === "ok" ? result.bytes : new Uint8Array();
};

/** gzip's two-byte magic number, so an upload need not trust its name. */
export const isGzip = (bytes: Uint8Array): boolean =>
  bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;

