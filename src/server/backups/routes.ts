import { Effect, Layer, Option, Schema } from "effect";

import {
  archiveFilename,
  archiveCounts,
  maxRestoreArchiveBytes,
  parseArchiveText,
} from "~/api/archive";
import {
  BackupParams,
  BackupResult,
  parseBackupDownloadPath,
  uploadsPath,
  type UploadResult,
} from "~/api/backups";

import { randomToken } from "../crypto";
import { DatabaseLive } from "../db";
import { Accounts } from "../db/accounts";
import { Jobs as JobsStore } from "../db/jobs";
import { Sessions } from "../db/sessions";
import { CloudflareEnvLive, type Env } from "../env";
import { Session } from "../session";
import { gunzipWithin, isGzip } from "../workflows/archiveWriter";

/**
 * The two backup routes that cannot be part of the JSON contract (T21).
 *
 * `POST /api/uploads` accepts `multipart/form-data` and `GET
 * /api/backups/:jobId/download` streams an R2 object with its own filename.
 * Both are raw handlers, like the OAuth and share-card routes, and both check
 * the session themselves because they run before the `HttpApi`.
 */

/**
 * Both the compressed upload and its decompressed JSON are capped at the same
 * restore size: the route buffers both, so either can exhaust the isolate.
 */
export const maxUploadBytes = maxRestoreArchiveBytes;
export const maxArchiveBytes = maxRestoreArchiveBytes;

/** The cap in whole megabytes, for the messages a person sees. */
const maxRestoreMegabytes = Math.round(maxRestoreArchiveBytes / (1024 * 1024));

const json = (
  body: unknown,
  status: number,
  headers: Record<string, string> = {},
): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers,
    },
  });

const unauthorized = (): Response =>
  json({ _tag: "Unauthorized", message: "Sign in to continue." }, 401);

const tooLarge = (): Response =>
  json(
    {
      _tag: "UploadTooLarge",
      message: `Restore archives must be ${maxRestoreMegabytes} MB or smaller. A backup can be split by choosing fewer items.`,
    },
    413,
  );

const invalidArchive = (reason: string): Response =>
  json({ _tag: "InvalidArchive", reason }, 422);

const notFound = (): Response =>
  json({ _tag: "NotFound", message: "That backup does not exist." }, 404);

const expired = (): Response =>
  json(
    {
      _tag: "BackupExpired",
      message: "This download has expired. Create a new backup.",
    },
    410,
  );

const failed = (): Response =>
  json(
    {
      _tag: "UpstreamError",
      message: "Spotistats could not reach storage. Try again.",
    },
    502,
  );

/** The text of an uploaded file, decompressed when it is gzip. */
const readUpload = async (
  file: File,
): Promise<
  { readonly text: string; readonly bytes: number } | { readonly error: Response }
> => {
  let bytes: Uint8Array | null = new Uint8Array(await file.arrayBuffer());

  if (isGzip(bytes)) {
    const plain = await gunzipWithin(bytes, maxArchiveBytes);

    // Drop the compressed copy before decoding. The JSON string is the largest
    // allocation on this path, and holding both is how a capped upload still
    // turns into an out-of-memory.
    // oxlint-disable-next-line eslint/no-useless-assignment -- releasing the buffer is the point
    bytes = null;

    if (plain.kind === "too-large") return { error: tooLarge() };

    return {
      text: new TextDecoder().decode(plain.bytes),
      bytes: plain.bytes.length,
    };
  }

  if (bytes.length > maxArchiveBytes) return { error: tooLarge() };

  const length = bytes.length;
  const text = new TextDecoder().decode(bytes);

  // The decoded string no longer needs the bytes it came from.
  // oxlint-disable-next-line eslint/no-useless-assignment -- releasing the buffer is the point
  bytes = null;

  return { text, bytes: length };
};

const safeFilename = (value: string): string =>
  value.replaceAll(/[^A-Za-z0-9._-]/g, "_").slice(0, 200);

const multipartMessage =
  'Send the archive as multipart/form-data with a "file" field.';

export interface BackupRoutes {
  /** `POST /api/uploads`, or null for every other request. */
  readonly upload: (request: Request) => Promise<Response | null>;
  /** `GET /api/backups/:jobId/download`, or null for every other request. */
  readonly download: (request: Request) => Promise<Response | null>;
}

export const createBackupRoutes = (env: Env): BackupRoutes => {
  const database = DatabaseLive(env.DB);
  const platform = Layer.merge(database, CloudflareEnvLive(env));
  const session = Session.layer.pipe(
    Layer.provide(
      Layer.mergeAll(Accounts.layer, Sessions.layer).pipe(Layer.provide(platform)),
    ),
  );
  const jobs = JobsStore.layer.pipe(Layer.provide(platform));

  const resolveAccount = async (
    request: Request,
  ): Promise<{ readonly id: string } | null> =>
    Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* Session;
        const resolved = yield* service.resolve(request);

        return resolved === null ? null : { id: resolved.account.id };
      }).pipe(Effect.provide(session)),
    );

  const loadJob = async (
    accountId: string,
    jobId: string,
  ): Promise<{
    readonly id: string;
    readonly kind: string;
    readonly paramsJson: string;
    readonly resultJson: string | null;
    readonly finishedAt: number | null;
  } | null> =>
    Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* JobsStore;
        const job = yield* store.byId(jobId);

        if (job === null || job.accountId !== accountId) return null;

        return {
          id: job.id,
          kind: job.kind,
          paramsJson: job.paramsJson,
          resultJson: job.resultJson,
          finishedAt: job.finishedAt,
        };
      }).pipe(Effect.provide(jobs)),
    );

  /**
   * Resolves the session, keeping "no session" apart from a failed lookup.
   *
   * A database or session outage is a 502, not a 401: answering 401 would sign
   * the person out of the app for something that did not touch their session.
   */
  const resolveAccountSafely = async (
    request: Request,
    route: "upload" | "download",
  ): Promise<{ readonly id: string } | { readonly error: Response } | null> => {
    try {
      return await resolveAccount(request);
    } catch (cause) {
      console.error(`Could not resolve the session for the backup ${route}`, cause);

      return { error: failed() };
    }
  };

  /** Reads the job row; a storage failure is a 502, never a missing backup. */
  const loadJobSafely = async (
    accountId: string,
    jobId: string,
  ): Promise<
    | Awaited<ReturnType<typeof loadJob>>
    | { readonly error: Response }
  > => {
    try {
      return await loadJob(accountId, jobId);
    } catch (cause) {
      console.error(`Could not read backup ${jobId}`, cause);

      return { error: failed() };
    }
  };

  return {
    upload: async (request) => {
      const url = new URL(request.url, "http://localhost");

      if (url.pathname !== uploadsPath || request.method !== "POST") return null;

      // The declared size is checked before the body is read; the actual file
      // size is checked again below because a client can omit the header.
      const declared = Number(request.headers.get("content-length") ?? "0");

      if (Number.isFinite(declared) && declared > maxUploadBytes) {
        return tooLarge();
      }

      const account = await resolveAccountSafely(request, "upload");

      if (account === null) return unauthorized();
      if ("error" in account) return account.error;

      let form: FormData;

      try {
        form = await request.formData();
      } catch {
        return json(
          { _tag: "UploadInvalid", message: multipartMessage },
          400,
        );
      }

      const file = form.get("file");

      if (!(file instanceof File)) {
        return json(
          { _tag: "UploadInvalid", message: multipartMessage },
          400,
        );
      }

      if (file.size > maxUploadBytes) return tooLarge();

      let read: Awaited<ReturnType<typeof readUpload>>;

      try {
        read = await readUpload(file);
      } catch {
        return invalidArchive("This archive could not be decompressed.");
      }

      if ("error" in read) return read.error;

      const parsed = parseArchiveText(read.text);

      if (parsed.kind === "invalid") return invalidArchive(parsed.reason);

      const uploadId = randomToken(16);
      const key = `uploads/${account.id}/${uploadId}`;

      try {
        // The stored copy is uncompressed JSON: the restore reader (T20) reads
        // it with `object.json()`, and R2's per-upload size is not an issue
        // because the lifecycle deletes uploads after seven days.
        await env.FILES.put(key, read.text, {
          httpMetadata: { contentType: "application/json; charset=utf-8" },
        });
      } catch (cause) {
        console.error(`Could not store upload ${key}`, cause);

        return failed();
      }

      const result: UploadResult = {
        uploadId,
        filename: file.name,
        bytes: read.bytes,
        source: parsed.archive.source,
        createdAt: parsed.archive.createdAt,
        counts: archiveCounts(parsed.archive),
      };

      return json(result, 201);
    },

    download: async (request) => {
      const url = new URL(request.url, "http://localhost");
      const jobId = parseBackupDownloadPath(url.pathname);

      if (jobId === null || request.method !== "GET") return null;

      const account = await resolveAccountSafely(request, "download");

      if (account === null) return unauthorized();
      if ("error" in account) return account.error;

      const job = await loadJobSafely(account.id, jobId);

      if (job === null) return notFound();
      if ("error" in job) return job.error;
      if (job.kind !== "backup") return notFound();

      const result = (() => {
        if (job.resultJson === null) return null;

        try {
          return Option.getOrNull(
            Schema.decodeUnknownOption(BackupResult)(JSON.parse(job.resultJson)),
          );
        } catch {
          return null;
        }
      })();

      const params = (() => {
        try {
          return Option.getOrNull(
            Schema.decodeUnknownOption(BackupParams)(JSON.parse(job.paramsJson)),
          );
        } catch {
          return null;
        }
      })();

      const fallbackCreatedAt = new Date(
        job.finishedAt ?? Date.now(),
      ).toISOString();
      const filename = safeFilename(
        result?.filename ??
          archiveFilename(params?.service ?? "library", fallbackCreatedAt),
      );

      let object: R2ObjectBody | null;

      try {
        object = await env.FILES.get(`backups/${account.id}/${jobId}.json.gz`);
      } catch (cause) {
        console.error(`Could not read backup ${jobId}`, cause);

        return failed();
      }

      if (object === null) return expired();

      return new Response(object.body, {
        status: 200,
        headers: {
          "Content-Type": "application/gzip",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Content-Length": String(object.size),
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    },
  };
};
