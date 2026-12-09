import { Effect, Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AcquireRequest, AcquireResult } from "../limiter/bucket";
import {
  type LimiterNamespace,
  type LimiterStub,
  Upstream,
  type UpstreamOptions,
} from "../limiter/client";
import type { ReportReply } from "../limiter/protocol";
import { nextPathFor, serviceFetch } from "./http";

/** The platform's opaque id, stood in for by its name. */
const idOf = (name: string): DurableObjectId => ({
  name,
  toString: () => name,
  equals: (other) => other.name === name,
});

const limiter = (overrides: Partial<LimiterStub> = {}): LimiterStub => ({
  acquire: async () => ({ kind: "granted", grantedAtMs: 0 }),
  report429: async () => ({ kind: "reported" }),
  ...overrides,
});

const namespaceOf = (stub: LimiterStub): LimiterNamespace => ({
  idFromName: idOf,
  get: () => stub,
});

const noWaiting: UpstreamOptions = {
  maxAttempts: 1,
  sleep: () => Effect.void,
  random: () => 0,
  baseDelayMs: 500,
};

const layerWith = (stub: LimiterStub, options: UpstreamOptions = {}) =>
  Upstream.layer({ UPSTREAM_LIMITER: namespaceOf(stub) }, {
    ...noWaiting,
    ...options,
  });

const program = (
  service: Parameters<typeof serviceFetch>[0],
  schema: Parameters<typeof serviceFetch>[2]["schema"],
  options: { readonly cost: number; readonly priority: "interactive" | "sync" | "bulk"; readonly scopes?: readonly string[] },
) =>
  serviceFetch(service, new Request("https://api.test/resource"), {
    ...options,
    schema,
  });

const decodeList = (
  stub: LimiterStub,
  options: UpstreamOptions = {},
  service: Parameters<typeof serviceFetch>[0] = "spotify",
) =>
  Effect.runPromise(
    program(service, Schema.Struct({ items: Schema.Array(Schema.String) }), {
      cost: 1,
      priority: "interactive",
    }).pipe(Effect.provide(layerWith(stub, options))),
  );

interface Failure {
  readonly _tag: string;
  readonly service?: string;
  readonly status?: number | null;
  readonly retryAfterMs?: number;
  readonly scopes?: readonly string[];
  readonly message?: string;
}

const failureOf = (promise: Promise<unknown>): Promise<Failure> =>
  promise.then(
    () => {
      throw new Error("Expected the program to fail");
    },
    (error: Failure) => error,
  );

afterEach(() => vi.unstubAllGlobals());

describe("successful calls", () => {
  it("decodes the body through the caller's schema", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ items: ["one", "two"] })),
    );

    await expect(decodeList(limiter())).resolves.toEqual({
      items: ["one", "two"],
    });
  });

  it("acquires the limiter with the caller's cost and priority", async () => {
    const acquire = vi.fn(
      async (_request: AcquireRequest): Promise<AcquireResult> => ({
        kind: "granted",
        grantedAtMs: 0,
      }),
    );
    const stub = limiter({ acquire });
    const idFromName = vi.fn(idOf);
    const namespace: LimiterNamespace = {
      idFromName,
      get: () => stub,
    };
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [] })));

    await Effect.runPromise(
      serviceFetch(
        "youtube-music",
        new Request("https://api.test/search"),
        {
          cost: 100,
          priority: "bulk",
          schema: Schema.Struct({ items: Schema.Array(Schema.String) }),
        },
      ).pipe(
        Effect.provide(
          Upstream.layer({ UPSTREAM_LIMITER: namespace }, noWaiting),
        ),
      ),
    );

    expect(acquire).toHaveBeenCalledWith({ cost: 100, priority: "bulk" });
    expect(idFromName).toHaveBeenCalledWith("youtube-music");
  });

  it("returns null for an empty 204 body", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 204 })));

    const result = await Effect.runPromise(
      program("spotify", Schema.NullOr(Schema.String), {
        cost: 1,
        priority: "sync",
      }).pipe(Effect.provide(layerWith(limiter()))),
    );

    expect(result).toBeNull();
  });
});

describe("pagination links", () => {
  const origin = "https://api.spotify.com";

  it("resolves a relative link against the API origin", () => {
    expect(nextPathFor("/v1/me/playlists?offset=50", origin)).toBe(
      "https://api.spotify.com/v1/me/playlists?offset=50",
    );
  });

  it("keeps an absolute link on the same origin", () => {
    expect(
      nextPathFor("https://api.spotify.com/v1/me/tracks?offset=50", origin),
    ).toBe("https://api.spotify.com/v1/me/tracks?offset=50");
  });

  it("refuses a link to another host", () => {
    expect(nextPathFor("https://evil.test/steal?offset=50", origin)).toBeNull();
    expect(nextPathFor("//evil.test/steal", origin)).toBeNull();
  });

  it("treats a missing link as the end of pagination", () => {
    expect(nextPathFor(null, origin)).toBeNull();
    expect(nextPathFor(undefined, origin)).toBeNull();
    expect(nextPathFor("", origin)).toBeNull();
  });
});

describe("auth and scopes", () => {
  it("maps a 401 to ServiceUnauthorized", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("denied", { status: 401 })));

    const error = await failureOf(decodeList(limiter()));

    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      _tag: "ServiceUnauthorized",
      service: "spotify",
    });
  });

  it("maps a 403 that names a scope to ServiceScopeMissing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("Insufficient client scope: user-library-modify", {
            status: 403,
          }),
      ),
    );

    const error = await failureOf(
      Effect.runPromise(
        program("spotify", Schema.Struct({ items: Schema.Array(Schema.String) }), {
          cost: 1,
          priority: "interactive",
          scopes: ["user-library-modify"],
        }).pipe(Effect.provide(layerWith(limiter()))),
      ),
    );

    expect(error).toMatchObject({
      _tag: "ServiceScopeMissing",
      service: "spotify",
      scopes: ["user-library-modify"],
    });
  });

  it("recognises a scope error in WWW-Authenticate", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("forbidden", {
            status: 403,
            headers: {
              "WWW-Authenticate": 'Bearer error="insufficient_scope"',
            },
          }),
      ),
    );

    const error = await failureOf(decodeList(limiter()));

    expect(error).toMatchObject({ _tag: "ServiceScopeMissing", scopes: [] });
  });

  it("does not read a bare mention of scope as a missing scope", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("This playlist is out of scope for your account", {
            status: 403,
          }),
      ),
    );

    expect(await failureOf(decodeList(limiter()))).toMatchObject({
      _tag: "ServiceUpstreamError",
      status: 403,
    });
  });

  it("reads a token-endpoint 401 body instead of calling it a rejected token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "invalid_client" }), {
            status: 401,
          }),
      ),
    );

    const error = await failureOf(
      Effect.runPromise(
        serviceFetch(
          "youtube-music",
          new Request("https://oauth2.googleapis.com/token", {
            method: "POST",
            body: "grant_type=refresh_token",
          }),
          {
            cost: 1,
            priority: "interactive",
            tokenEndpoint: true,
            schema: Schema.Struct({ access_token: Schema.String }),
          },
        ).pipe(Effect.provide(layerWith(limiter()))),
      ),
    );

    expect(error).toMatchObject({
      _tag: "ServiceUpstreamError",
      status: 401,
      message: expect.stringContaining("invalid_client"),
    });
  });

  it("leaves an ordinary 403 as an upstream error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("This playlist is private", { status: 403 })),
    );

    const error = await failureOf(decodeList(limiter()));

    expect(error).toMatchObject({
      _tag: "ServiceUpstreamError",
      status: 403,
      message: expect.stringContaining("private"),
    });
  });

  it("does not treat an ordinary permission refusal as missing scopes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("You do not have permission to modify this playlist", {
            status: 403,
          }),
      ),
    );

    const error = await failureOf(decodeList(limiter()));

    expect(error).toMatchObject({
      _tag: "ServiceUpstreamError",
      status: 403,
      message: expect.stringContaining("permission"),
    });
  });

  it("recognises Google's insufficient authentication scopes wording", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            "Request had insufficient authentication scopes.",
            { status: 403 },
          ),
      ),
    );

    expect(await failureOf(decodeList(limiter(), {}, "youtube-music"))).toMatchObject({
      _tag: "ServiceScopeMissing",
    });
  });

  it("recognises Google's insufficientPermissions reason", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              error: {
                status: "PERMISSION_DENIED",
                details: [{ reason: "insufficientPermissions" }],
              },
            }),
            { status: 403 },
          ),
      ),
    );

    expect(await failureOf(decodeList(limiter()))).toMatchObject({
      _tag: "ServiceScopeMissing",
    });
  });
});

describe("rate limits", () => {
  it("maps a 429 to ServiceRateLimited with the header's delay", async () => {
    const report429 = vi.fn(
      async (): Promise<ReportReply> => ({ kind: "reported" }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("slow down", {
            status: 429,
            headers: { "Retry-After": "2" },
          }),
      ),
    );

    const error = await failureOf(decodeList(limiter({ report429 })));

    expect(error).toMatchObject({
      _tag: "ServiceRateLimited",
      retryAfterMs: 2000,
    });
    expect(report429).toHaveBeenCalledWith(2000);
  });

  it("retries through the limiter after a 429", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("slow down", {
          status: 429,
          headers: { "Retry-After": "1" },
        }),
      )
      .mockResolvedValueOnce(Response.json({ items: ["after retry"] }));
    vi.stubGlobal("fetch", fetchMock);

    const sleeps: number[] = [];
    const result = await decodeList(limiter(), {
      maxAttempts: 2,
      sleep: (ms) => {
        sleeps.push(ms);
        return Effect.void;
      },
    });

    expect(result).toEqual({ items: ["after retry"] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleeps).toEqual([1000]);
  });

  it("retries a write with its body intact", async () => {
    const bodies: string[] = [];
    const fetchMock = vi.fn(async (request: Request) => {
      // Reading the body is what a real fetch does; a retry that reuses the
      // original Request would throw "body already used" here.
      bodies.push(await request.text());

      return bodies.length === 1
        ? new Response("slow down", {
            status: 429,
            headers: { "Retry-After": "1" },
          })
        : Response.json({ items: ["written"] });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await Effect.runPromise(
      serviceFetch(
        "spotify",
        new Request("https://api.test/playlists/1/tracks", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ uris: ["spotify:track:1"] }),
        }),
        {
          cost: 1,
          priority: "interactive",
          schema: Schema.Struct({ items: Schema.Array(Schema.String) }),
        },
      ).pipe(
        Effect.provide(
          layerWith(limiter(), {
            maxAttempts: 2,
            sleep: () => Effect.void,
          }),
        ),
      ),
    );

    expect(result).toEqual({ items: ["written"] });
    expect(bodies).toEqual([
      JSON.stringify({ uris: ["spotify:track:1"] }),
      JSON.stringify({ uris: ["spotify:track:1"] }),
    ]);
  });
});

describe("upstream failures", () => {
  it("maps a 5xx to ServiceUpstreamError with its status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("unavailable", { status: 503 })),
    );

    const error = await failureOf(decodeList(limiter()));

    expect(error).toMatchObject({
      _tag: "ServiceUpstreamError",
      status: 503,
      message: expect.stringContaining("unavailable"),
    });
  });

  it("maps any other non-ok status to ServiceUpstreamError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("missing", { status: 404 })),
    );

    expect(await failureOf(decodeList(limiter()))).toMatchObject({
      _tag: "ServiceUpstreamError",
      status: 404,
    });
  });

  it("maps a network rejection to ServiceUpstreamError with no status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("connection reset");
      }),
    );

    expect(await failureOf(decodeList(limiter()))).toMatchObject({
      _tag: "ServiceUpstreamError",
      status: null,
    });
  });

  it("maps an unreadable body to ServiceUpstreamError", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response("not json", {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    expect(await failureOf(decodeList(limiter()))).toMatchObject({
      _tag: "ServiceUpstreamError",
      message: expect.stringContaining("unreadable"),
    });
  });

  it("maps a schema mismatch to ServiceUpstreamError", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ items: [1] })));

    expect(await failureOf(decodeList(limiter()))).toMatchObject({
      _tag: "ServiceUpstreamError",
      message: expect.stringContaining("Unexpected spotify response"),
    });
  });
});