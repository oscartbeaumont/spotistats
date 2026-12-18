import { createHash } from "node:crypto";

import type { Schema } from "effect";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { Env } from "../env";
import { SqliteD1 } from "../sqliteD1";
import { createTestDatabase, type TestDatabase } from "../db/testDatabase";
import { createBackupRoutes, maxUploadBytes, type BackupRoutes } from "./routes";

/**
 * The upload and download routes (T21 steps 2 to 4).
 *
 * The upload is checked for both a plain JSON archive and a gzipped one,
 * because a backup is downloaded as `.json.gz` and then restored through the
 * same route. The download is checked for the owner, another account and an
 * expired object.
 */

const token = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
const sessionId = createHash("sha256").update(token).digest("hex");

interface StoredObject {
  readonly bytes: Uint8Array;
}

interface UploadBody {
  readonly uploadId: string;
  readonly filename: string;
  readonly counts: {
    readonly playlists: number;
    readonly likedTracks: number;
    readonly savedAlbums: number;
    readonly followedArtists: number;
    readonly history: number;
  };
}

interface ErrorBody {
  readonly _tag: string;
  readonly reason?: string;
  readonly message?: string;
}

interface MockBucket {
  put(key: string, value: string): Promise<void>;
  get(key: string): Promise<{
    readonly body: ReadableStream<Uint8Array>;
    readonly size: number;
    json(): Promise<Schema.Json>;
  } | null>;
}

let test: TestDatabase;
let routes: BackupRoutes;
let objects: Map<string, StoredObject>;

const archiveJson = (): string =>
  JSON.stringify({
    format: "everyplay-archive",
    version: 1,
    createdAt: "2026-08-01T10:00:00.000Z",
    source: { service: "spotify", displayName: "Oscar" },
    playlists: [
      {
        name: "Chill",
        tracks: [
          {
            service: "spotify",
            id: "a",
            title: "First",
            artists: ["The Artist"],
          },
        ],
      },
    ],
    likedTracks: [],
    savedAlbums: [],
    followedArtists: [],
    history: [],
  });

const gzip = async (text: string): Promise<Uint8Array<ArrayBuffer>> => {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) break;

    chunks.push(value);
    total += value.length;
  }

  const out = new Uint8Array(total);
  let offset = 0;

  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }

  return out;
};

const upload = (
  content: BlobPart,
  name = "everyplay-spotify-2026-08-01.json",
  options: { readonly signedIn?: boolean; readonly length?: number } = {},
): Request => {
  const form = new FormData();

  form.set("file", new File([content], name, { type: "application/json" }));

  const headers: Record<string, string> = {};

  if (options.signedIn !== false) headers["cookie"] = `ss_session=${token}`;
  if (options.length !== undefined) headers["content-length"] = String(options.length);

  return new Request("http://everyplay.test/api/uploads", {
    method: "POST",
    headers,
    body: form,
  });
};

const download = (
  jobId: string,
  options: { readonly signedIn?: boolean } = {},
): Request =>
  new Request(`http://everyplay.test/api/backups/${jobId}/download`, {
    headers:
      options.signedIn === false ? {} : { cookie: `ss_session=${token}` },
  });

const jobRow = (
  id: string,
  accountId: string,
  params: Schema.Json,
  result: Schema.Json | null,
): void => {
  const now = Date.now();

  test.database
    .prepare(
      `INSERT INTO jobs
        (id, account_id, kind, status, params_json, result_json, result_seen,
         created_at, updated_at, finished_at)
       VALUES (?, ?, 'backup', ?, ?, ?, 1, ?, ?, ?)`,
    )
    .run(
      id,
      accountId,
      result === null ? "failed" : "succeeded",
      JSON.stringify(params),
      result === null ? null : JSON.stringify(result),
      now,
      now,
      result === null ? null : now,
    );
};

const backupResult = (service: string) => ({
  service,
  filename: `everyplay-${service}-2026-08-01.json.gz`,
  downloadUrl: "/api/backups/job-1/download",
  bytes: 4,
  counts: {
    playlists: 1,
    likedTracks: 0,
    savedAlbums: 0,
    followedArtists: 0,
    history: 0,
  },
});

beforeEach(() => {
  test = createTestDatabase();
  objects = new Map();

  const bucket: MockBucket = {
    put: async (key, value) => {
      objects.set(key, { bytes: new TextEncoder().encode(value) });
    },
    get: async (key) => {
      const stored = objects.get(key);

      if (stored === undefined) return null;

      return {
        body: new Blob([Uint8Array.from(stored.bytes)]).stream(),
        size: stored.bytes.length,
        json: async (): Promise<Schema.Json> =>
          JSON.parse(new TextDecoder().decode(stored.bytes)) as Schema.Json,
      };
    },
  };

  const now = Date.now();

  test.database
    .prepare(
      "INSERT INTO accounts (id, display_name, timezone, created_at, updated_at, last_seen_at) VALUES ('account-1', 'Oscar', 'UTC', ?, ?, ?), ('account-2', 'Someone', 'UTC', ?, ?, ?)",
    )
    .run(now, now, now, now, now, now);
  test.database
    .prepare(
      "INSERT INTO sessions (id, account_id, created_at, expires_at, last_seen_at) VALUES (?, 'account-1', ?, ?, ?)",
    )
    .run(sessionId, now, now + 86_400_000, now);

  // The route only reads the database and the object store.
  // oxlint-disable-next-line quality/no-chained-type-assertions -- a partial Worker binding set is enough for the route
  const env = {
    DB: new SqliteD1(test.database),
    FILES: bucket,
  } as unknown as Env;

  routes = createBackupRoutes(env);
});

afterEach(() => {
  test.close();
});

describe("POST /api/uploads", () => {
  it("accepts a JSON archive and stores it where a restore reads it", async () => {
    const response = await routes.upload(upload(archiveJson()));
    const body = (await response?.json()) as UploadBody;

    expect(response?.status).toBe(201);
    expect(response?.headers.get("cache-control")).toBe("no-store");
    expect(body.filename).toBe("everyplay-spotify-2026-08-01.json");
    expect(body.counts).toEqual({
      playlists: 1,
      likedTracks: 0,
      savedAlbums: 0,
      followedArtists: 0,
      history: 0,
    });

    const stored = objects.get(`uploads/account-1/${body.uploadId}`);

    expect(stored).toBeDefined();
    expect(JSON.parse(new TextDecoder().decode(stored?.bytes))).toMatchObject({
      format: "everyplay-archive",
      version: 1,
    });
  });

  it("decompresses a gzipped backup before storing it", async () => {
    const response = await routes.upload(
      upload(await gzip(archiveJson()), "everyplay-spotify-2026-08-01.json.gz"),
    );
    const body = (await response?.json()) as UploadBody;
    const stored = objects.get(`uploads/account-1/${body.uploadId}`);
    const text = new TextDecoder().decode(stored?.bytes);

    expect(response?.status).toBe(201);
    expect(text.startsWith('{"format":"everyplay-archive"')).toBe(true);
  });

  it("accepts an archive created before the Everyplay rename", async () => {
    const legacy = archiveJson().replace(
      "everyplay-archive",
      "spotistats-archive",
    );
    const response = await routes.upload(
      upload(await gzip(legacy), "spotistats-spotify-2026-08-01.json.gz"),
    );

    expect(response?.status).toBe(201);
  });

  it("refuses a file that is not an archive", async () => {
    const response = await routes.upload(upload(JSON.stringify({ hello: "world" })));
    const body = (await response?.json()) as ErrorBody;

    expect(response?.status).toBe(422);
    expect(body).toEqual({
      _tag: "InvalidArchive",
      reason: "This file is not an Everyplay archive.",
    });
  });

  it("refuses a request with no session", async () => {
    const response = await routes.upload(
      upload(archiveJson(), "x.json", { signedIn: false }),
    );

    expect(response?.status).toBe(401);
  });

  it("refuses a declared body over the upload limit", async () => {
    const response = await routes.upload(
      upload(archiveJson(), "x.json", { length: maxUploadBytes + 1 }),
    );

    expect(response?.status).toBe(413);
  });

  it("answers 502, not 401, when the session lookup fails", async () => {
    test.database.exec("DROP TABLE sessions");

    const response = await routes.upload(upload(archiveJson()));

    expect(response?.status).toBe(502);
  });

  it("ignores other paths", async () => {
    const response = await routes.upload(
      new Request("http://everyplay.test/api/backups/job-1/download"),
    );

    expect(response).toBeNull();
  });
});

describe("GET /api/backups/:jobId/download", () => {
  const params = {
    service: "spotify",
    include: {
      playlists: true,
      likedTracks: false,
      savedAlbums: false,
      followedArtists: false,
      history: false,
    },
  };

  it("streams the owner's object with its download filename", async () => {
    jobRow("job-1", "account-1", params, backupResult("spotify"));

    const bytes = await gzip(archiveJson());

    objects.set("backups/account-1/job-1.json.gz", { bytes });

    const response = await routes.download(download("job-1"));
    const body = await response?.arrayBuffer();

    expect(response?.status).toBe(200);
    expect(response?.headers.get("content-type")).toBe("application/gzip");
    expect(response?.headers.get("content-disposition")).toBe(
      'attachment; filename="everyplay-spotify-2026-08-01.json.gz"',
    );
    expect(response?.headers.get("cache-control")).toBe("private, no-store");
    expect(body).toBeDefined();
    expect(new Uint8Array(body as ArrayBuffer)).toEqual(bytes);
  });

  it("does not reveal another account's backup", async () => {
    jobRow("job-1", "account-2", params, backupResult("spotify"));
    objects.set("backups/account-2/job-1.json.gz", {
      bytes: await gzip(archiveJson()),
    });

    const response = await routes.download(download("job-1"));

    expect(response?.status).toBe(404);
  });

  it("says the download expired when the object is gone", async () => {
    jobRow("job-1", "account-1", params, backupResult("spotify"));

    const response = await routes.download(download("job-1"));
    const body = (await response?.json()) as ErrorBody;

    expect(response?.status).toBe(410);
    expect(body.message).toBe(
      "This download has expired. Create a new backup.",
    );
  });

  it("requires a session", async () => {
    jobRow("job-1", "account-1", params, backupResult("spotify"));

    const response = await routes.download(download("job-1", { signedIn: false }));

    expect(response?.status).toBe(401);
  });

  it("answers 502, not 404, when the job lookup fails", async () => {
    test.database.exec("DROP TABLE jobs");

    const response = await routes.download(download("job-1"));

    expect(response?.status).toBe(502);
  });
});
