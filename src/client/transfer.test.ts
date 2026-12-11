import { describe, expect, it } from "vitest";

import { maxRestoreArchiveBytes } from "~/api/archive";
import { TooManyActiveJobs } from "~/api/jobs";
import {
  ServiceNotSupported,
  ServiceScopeMissing,
  TransferInvalid,
} from "~/api/transfers";

import {
  jobReportPath,
  reportFileName,
  transferFailure,
  uploadArchive,
  uploadFailureMessage,
} from "./transfer";

const upload = {
  uploadId: "abc123",
  filename: "spotistats-spotify-2026-12-01.zip",
  bytes: 2048,
  source: { service: "spotify", displayName: "Dana Lopez" },
  createdAt: "2026-12-01T09:00:00.000Z",
  counts: {
    playlists: 4,
    likedTracks: 120,
    savedAlbums: 8,
    followedArtists: 12,
    history: 0,
  },
};

const file = (size: number): File =>
  new File([new Uint8Array(size)], "backup.zip", { type: "application/zip" });

/** A stand-in for `fetch` that answers from a handler instead of the network. */
const fakeFetch = (
  handler: (url: string, init: RequestInit) => Response | Promise<Response>,
): typeof fetch => {
  const impl = (input: RequestInfo | URL, init?: RequestInit) =>
    Promise.resolve(handler(String(input), init ?? {}));

  return impl;
};

describe("transfer failures", () => {
  it("turns the transfer cap into a conflict the page can explain", () => {
    const failure = transferFailure(
      new TooManyActiveJobs({ message: "Two transfers are already running.", limit: 2 }),
    );

    expect(failure).toEqual({
      kind: "active-jobs",
      message: "Two transfers are already running.",
      limit: 2,
    });
  });

  it("keeps the service and capability a refusal names", () => {
    expect(
      transferFailure(new ServiceScopeMissing({ service: "youtube-music", scopes: ["write"] })),
    ).toEqual({ kind: "scopes", service: "youtube-music" });

    expect(
      transferFailure(
        new ServiceNotSupported({ service: "youtube-music", capability: "saved albums" }),
      ),
    ).toEqual({
      kind: "unsupported",
      service: "youtube-music",
      capability: "saved albums",
    });

    expect(transferFailure(new TransferInvalid({ message: "Choose at least one thing." }))).toEqual({
      kind: "invalid",
      message: "Choose at least one thing.",
    });
  });

  it("falls back to the shared wording for anything else", () => {
    expect(transferFailure(new Error("boom")).kind).toBe("generic");
  });
});

describe("upload messages", () => {
  it("prefers the sentence the upload route wrote", () => {
    expect(
      uploadFailureMessage(413, {
        _tag: "UploadTooLarge",
        message: "Backups must be 100 MB or smaller.",
      }),
    ).toBe("Backups must be 100 MB or smaller.");

    expect(
      uploadFailureMessage(422, { _tag: "InvalidArchive", reason: "version 9 is not supported" }),
    ).toBe("That archive can't be restored: version 9 is not supported");
  });

  it("falls back to the status when the body has no sentence", () => {
    expect(uploadFailureMessage(413, null)).toBe(
      "That file is larger than the 25 MB limit.",
    );
    expect(uploadFailureMessage(400, null)).toBe(
      "Send the backup as a .zip, .json or .json.gz file.",
    );
    expect(uploadFailureMessage(500, {})).toBe(
      "We couldn't read that file. Try the backup again.",
    );
  });
});

describe("uploadArchive", () => {
  it("decodes a stored upload", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fetchImpl = fakeFetch((url, init) => {
      calls.push({ url, body: init.body });

      return new Response(JSON.stringify(upload), { status: 201 });
    });

    const outcome = await uploadArchive(file(16), fetchImpl);

    expect(outcome).toEqual({ ok: true, upload });
    expect(calls[0]?.url).toBe("/api/uploads");
    expect(calls[0]?.body).toBeInstanceOf(FormData);
  });

  it("reports a refusal instead of throwing", async () => {
    const fetchImpl = fakeFetch(
      () =>
        new Response(JSON.stringify({ _tag: "InvalidArchive", reason: "not a backup" }), {
          status: 422,
        }),
    );

    expect(await uploadArchive(file(16), fetchImpl)).toEqual({
      ok: false,
      message: "That archive can't be restored: not a backup",
    });
  });

  it("reports a body that is not an upload", async () => {
    const fetchImpl = fakeFetch(
      () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );

    expect(await uploadArchive(file(16), fetchImpl)).toEqual({
      ok: false,
      message: "That file is not a Spotistats backup.",
    });
  });

  it("refuses an oversized file before the request starts", async () => {
    let called = false;
    const fetchImpl = fakeFetch(() => {
      called = true;

      return new Response("{}");
    });

    const outcome = await uploadArchive(
      file(maxRestoreArchiveBytes + 1),
      fetchImpl,
    );

    expect(outcome.ok).toBe(false);
    expect(called).toBe(false);
  });
});

describe("the download", () => {
  it("names the report path and a safe file", () => {
    expect(jobReportPath("01JQZ7M4Y3W9K5C2N8B6V4X1RA")).toBe(
      "/api/jobs/01JQZ7M4Y3W9K5C2N8B6V4X1RA/report",
    );
    expect(jobReportPath("a b")).toBe("/api/jobs/a%20b/report");
    expect(reportFileName("01JQZ7M4Y3W9K5C2N8B6V4X1RA")).toBe(
      "spotistats-transfer-x1ra.csv",
    );
  });
});
