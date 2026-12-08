import { Effect, Option, Stream } from "effect";
import type { Schema } from "effect";
import { describe, expect, it } from "vitest";

import type { JobEvent, JobItemInput } from "~/api/jobs";
import type { ReviewSubmission, TransferParams } from "~/api/transfers";
import { CAPABILITIES } from "~/server/services/capabilities";
import type {
  AlbumRef,
  ArtistRef,
  LibraryTrack,
  TrackRef,
} from "~/server/services/model";

import type { MatcherService } from "../matching/matcher";
import type { LibraryReader, LibraryWriter } from "../services/MusicService";
import { fakeService } from "../services/testDoubles";
import { createTransferIo, makeConnectionProvider } from "./transferIo";
import {
  escapeCsv,
  runTransfer,
  type SourceLibrary,
  type TransferIo,
  type TransferStep,
} from "./transferRun";
import { validateTransfer } from "../handlers/transfers";

/**
 * The fake two-service world the acceptance cases run in.
 *
 * `soundcloud` is the source and `spotify` the target so the service ids
 * differ exactly as they do in production. The target records every write, so
 * a resume can be checked for duplicate tracks rather than only for a count.
 */

const sourceTrack = (id: string, title: string): TrackRef => ({
  service: "soundcloud",
  id,
  title,
  artists: ["The Artist"],
  album: "The Album",
  durationMs: 180_000,
});

const targetTrack = (track: TrackRef): TrackRef => ({
  service: "spotify",
  id: `target-${track.id}`,
  title: track.title,
  artists: track.artists,
  album: track.album ?? null,
  durationMs: track.durationMs ?? null,
  isrc: null,
  imageUrl: null,
  url: null,
});

const libraryTrack = (id: string, title = `Track ${id}`): LibraryTrack => ({
  track: sourceTrack(id, title),
  addedAt: null,
});

const playlist = (
  id: string,
  name: string,
  tracks: readonly LibraryTrack[],
  ownedByUser = true,
) => ({
  playlist: {
    // The literal below satisfies PlaylistRef; keeping the value inferred
    // avoids widening the field types the runner reads.
    service: "soundcloud" as const,
    id,
    name,
    description: "A source description",
    public: false,
    collaborative: false,
    ownedByUser,
    trackCount: tracks.length,
    imageUrl: null,
    url: null,
  },
  tracks,
});

const source = (
  overrides: Partial<SourceLibrary> = {},
): SourceLibrary => ({
  source: "soundcloud",
  playlists: [playlist("p1", "Mix", [libraryTrack("1"), libraryTrack("2")])],
  likedTracks: null,
  savedAlbums: null,
  followedArtists: null,
  ...overrides,
});

const params = (overrides: Partial<TransferParams> = {}): TransferParams => ({
  source: { type: "service", service: "soundcloud" },
  target: "spotify",
  items: {
    playlists: "all",
    likedTracks: false,
    savedAlbums: false,
    followedArtists: false,
  },
  autoAccept: true,
  ...overrides,
});

class FakeSteps implements TransferStep {
  readonly cache = new Map<string, unknown>();
  readonly failOnce = new Set<string>();
  readonly sleeps: { readonly name: string; readonly ms: number }[] = [];
  event: ReviewSubmission | null = null;

  async do<A>(name: string, run: () => Promise<A>): Promise<A> {
    if (this.cache.has(name)) return this.cache.get(name) as A;

    if (this.failOnce.has(name)) {
      this.failOnce.delete(name);
      throw new Error(`simulated crash at ${name}`);
    }

    const value = await run();

    this.cache.set(name, value);

    return value;
  }

  async sleep(name: string, ms: number): Promise<void> {
    this.sleeps.push({ name, ms });
  }

  async waitForEvent<T>(): Promise<T> {
    return this.event as T;
  }
}

interface WrittenPlaylist {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly isPublic: boolean;
  readonly tracks: TrackRef[];
}

class FakeTarget {
  readonly playlists: WrittenPlaylist[] = [];
  readonly liked: TrackRef[] = [];
  readonly albums: AlbumRef[] = [];
  readonly artists: ArtistRef[] = [];
  quotaOnce = false;
  quotaAddOnce = false;
  quotaAlbumOnce = false;
  failLikedOnce = false;
  private nextId = 1;

  create = async (
    name: string,
    description: string | null,
    isPublic: boolean,
  ): Promise<{
    kind: "ok";
    playlist: { playlistId: string; url: string | null };
  }> => {
    const id = `created-${this.nextId++}`;

    this.playlists.push({ id, name, description, isPublic, tracks: [] });

    return {
      kind: "ok",
      playlist: { playlistId: id, url: `https://spotify.test/playlist/${id}` },
    };
  };

  add = async (
    playlistId: string,
    tracks: readonly TrackRef[],
  ): Promise<{ kind: "ok" } | { kind: "quota"; resumesAtMs: number }> => {
    if (this.quotaOnce || this.quotaAddOnce) {
      this.quotaOnce = false;
      this.quotaAddOnce = false;
      return { kind: "quota", resumesAtMs: 5_000 };
    }

    const target = this.playlists.find((entry) => entry.id === playlistId);

    target?.tracks.push(...tracks);

    return { kind: "ok" };
  };

  like = async (
    tracks: readonly TrackRef[],
  ): Promise<
    | { kind: "ok" }
    | { kind: "quota"; resumesAtMs: number }
    | { kind: "failed"; message: string }
  > => {
    if (this.quotaOnce) {
      this.quotaOnce = false;
      return { kind: "quota", resumesAtMs: 5_000 };
    }

    if (this.failLikedOnce) {
      this.failLikedOnce = false;
      return { kind: "failed", message: "The library refused the batch." };
    }

    this.liked.push(...tracks);

    return { kind: "ok" };
  };
}

interface World {
  readonly io: TransferIo;
  readonly steps: FakeSteps;
  readonly target: FakeTarget;
  readonly events: JobEvent[];
  readonly stored: JobItemInput[];
  readonly reports: string[];
}

const makeWorld = (
  library: SourceLibrary,
  options: {
    readonly writeBatchSize?: number;
    readonly cancelAfter?: number;
    readonly match?: (track: TrackRef) => {
      readonly status: "confident" | "review" | "missing";
      readonly best: TrackRef | null;
      readonly candidates: readonly TrackRef[];
    };
  } = {},
): World => {
  const steps = new FakeSteps();
  const target = new FakeTarget();
  const events: JobEvent[] = [];
  const stored: JobItemInput[] = [];
  const reports: string[] = [];
  let cancellations = 0;

  const match =
    options.match ??
    ((track: TrackRef) => ({
      status: "confident" as const,
      best: targetTrack(track),
      candidates: [targetTrack(track)],
    }));

  const io: TransferIo = {
    step: steps,
    targetService: "spotify",
    writeBatchSize: options.writeBatchSize ?? 2,
    publish: async (event) => {
      events.push(event);
    },
    storeItems: async (items) => {
      stored.push(...items);
    },
    readSource: async () => ({ kind: "ok", library }),
    match: async (track) => {
      if (track.title.includes("Broken")) {
        return { kind: "failed", message: "The catalog refused the search." };
      }

      return { kind: "ok", outcome: match(track) };
    },
    createPlaylist: target.create,
    addToPlaylist: target.add,
    likeTracks: target.like,
    saveAlbums: async (albums) => {
      target.albums.push(...albums);
      return { kind: "ok" };
    },
    followArtists: async (artists) => {
      target.artists.push(...artists);
      return { kind: "ok" };
    },
    resolveAlbum: async (album) => {
      if (target.quotaAlbumOnce) {
        target.quotaAlbumOnce = false;

        return { kind: "quota", resumesAtMs: 5_000 };
      }

      return {
        kind: "ok",
        album: {
          ...album,
          service: "spotify",
          id: `album-${album.title}`,
        },
      };
    },
    resolveArtist: async (artist) => ({
      kind: "ok",
      artist: {
        ...artist,
        service: "spotify",
        id: `artist-${artist.name}`,
      },
    }),
    writeReport: async (csv) => {
      reports.push(csv);
      return "/api/jobs/job-1/report";
    },
    isCancelled: async () => {
      cancellations += 1;

      return options.cancelAfter !== undefined && cancellations > options.cancelAfter;
    },
    cleanupSnapshots: async () => {},
    now: () => 1_000,
  };

  return { io, steps, target, events, stored, reports };
};

const run = (world: World, overrides: Partial<TransferParams> = {}) =>
  runTransfer(
    world.io,
    { accountId: "account-1", jobId: "job-1", params: params(overrides) },
    { itemThrottleMs: 0 },
  );

const doneEvent = (world: World) => {
  const event = world.events.find((candidate) => candidate.type === "done");

  return event?.type === "done" ? event : null;
};

describe("the source snapshot", () => {
  it("reuses the first read when the live library changes", async () => {
    const steps = new FakeSteps();
    const values = new Map<string, Schema.Json>();
    const snapshots = {
      put: async (key: string, value: unknown) => {
        values.set(key, structuredClone(value) as Schema.Json);
      },
      get: async (key: string) => {
        const value = values.get(key);

        return value === undefined ? undefined : structuredClone(value);
      },
      cleanup: async () => values.clear(),
    };
    let version = 0;
    let playlistReads = 0;
    const tracks = () =>
      version === 0
        ? [libraryTrack("1", "One"), libraryTrack("2", "Two")]
        : [libraryTrack("9", "Changed")];
    const library: LibraryReader = {
      playlists: () =>
        Stream.succeed([
          {
            service: "soundcloud",
            id: "p1",
            name: "Mix",
            description: null,
            public: false,
            collaborative: false,
            ownedByUser: true,
            trackCount: 2,
            imageUrl: null,
            url: null,
          },
        ]),
      playlistItems: () => {
        playlistReads += 1;

        return Stream.succeed(tracks());
      },
      likedTracks: () => Stream.empty,
      savedAlbums: () => Stream.empty,
      followedArtists: () => Stream.empty,
    };
    const matcher: MatcherService = {
      match: () => Effect.die("the source snapshot test never matches"),
    };
    const io = createTransferIo({
      jobId: "job-1",
      accountId: "account-1",
      snapshots,
      step: steps,
      publish: async () => {},
      storeItems: async () => {},
      source: {
        kind: "service",
        service: "soundcloud",
        library,
        connection: async () => ({
          identityId: "identity-1",
          externalUserId: "soundcloud-user",
          accessToken: "token",
          scopes: [],
        }),
        selection: {
          playlists: "all",
          likedTracks: false,
          savedAlbums: false,
          followedArtists: false,
        },
      },
      target: {
        service: fakeService("spotify"),
        connection: async () => ({
          identityId: "identity-2",
          externalUserId: "spotify-user",
          accessToken: "token",
          scopes: [],
        }),
      },
      matcher,
      isCancelled: async () => false,
      writeReport: async () => null,
    });

    const first = await io.readSource();

    version = 1;

    const second = await io.readSource();

    expect(first.kind).toBe("ok");
    expect(second).toEqual(first);
    expect(playlistReads).toBe(1);
    expect(steps.cache.has("read:playlist:p1:0")).toBe(true);
  });
});

describe("CSV escaping", () => {
  it("neutralises a formula in a cell", () => {
    for (const value of ["=1+1", "+cmd", "-1", "@SUM", "\tfoo", "\rfoo"]) {
      expect(escapeCsv(value)).toMatch(/^"'/);
    }

    expect(escapeCsv("Midnight City")).toBe('"Midnight City"');
    expect(escapeCsv('He said "hi"')).toBe('"He said ""hi"""');
  });
});

describe("a replayed transfer", () => {
  it("writes the snapshotted tracks even if the source changes after review", async () => {
    const steps = new FakeSteps();
    const values = new Map<string, Schema.Json>();
    const snapshots = {
      put: async (key: string, value: unknown) => {
        values.set(key, structuredClone(value) as Schema.Json);
      },
      get: async (key: string) => {
        const value = values.get(key);

        return value === undefined ? undefined : structuredClone(value);
      },
      cleanup: async () => values.clear(),
    };
    let version = 0;
    const tracks = () =>
      version === 0
        ? [
            libraryTrack("4", "Four"),
            libraryTrack("3", "Three"),
            libraryTrack("2", "Two"),
            libraryTrack("1", "One"),
          ]
        : [libraryTrack("9", "Changed")];
    const library: LibraryReader = {
      playlists: () => Stream.empty,
      playlistItems: () => Stream.empty,
      likedTracks: () => Stream.succeed(tracks()),
      savedAlbums: () => Stream.empty,
      followedArtists: () => Stream.empty,
    };
    const liked: TrackRef[] = [];
    const writer: LibraryWriter = {
      createPlaylist: () => Effect.die("not used"),
      addToPlaylist: () => Effect.void,
      likeTracks: (_connection, written) =>
        Effect.sync(() => {
          liked.push(...written);
        }),
      saveAlbums: () => Effect.void,
      followArtists: () => Effect.void,
    };
    const target = fakeService("youtube-music", {
      libraryWrite: Option.some(writer),
      catalog: Option.some({
        supportsIsrc: false,
        byIsrc: () => Effect.succeed(Option.none<TrackRef>()),
        search: () => Stream.empty,
      }),
    });
    const matcher: MatcherService = {
      match: (track) =>
        Effect.succeed({
          status: track.id === "4" ? "review" : "confident",
          confidence: track.id === "4" ? 0.8 : 1,
          best: {
            ...track,
            service: "youtube-music",
            id: `target-${track.id}`,
          },
          candidates: [
            {
              track: {
                ...track,
                service: "youtube-music",
                id: `target-${track.id}`,
              },
              score: track.id === "4" ? 0.8 : 1,
            },
          ],
          sourceKey: track.id,
          cached: false,
        }),
    };
    const io = createTransferIo({
      jobId: "job-replay",
      accountId: "account-1",
      snapshots,
      step: steps,
      publish: async () => {},
      storeItems: async () => {},
      source: {
        kind: "service",
        service: "soundcloud",
        library,
        connection: async () => ({
          identityId: "identity-1",
          externalUserId: "soundcloud-user",
          accessToken: "token",
          scopes: [],
        }),
        selection: {
          playlists: [],
          likedTracks: true,
          savedAlbums: false,
          followedArtists: false,
        },
      },
      target: {
        service: target,
        connection: async () => ({
          identityId: "identity-2",
          externalUserId: "youtube-user",
          accessToken: "token",
          scopes: [],
        }),
      },
      matcher,
      isCancelled: async () => false,
      writeReport: async () => null,
    });
    const request = {
      accountId: "account-1",
      jobId: "job-replay",
      params: params({
        items: {
          playlists: [],
          likedTracks: true,
          savedAlbums: false,
          followedArtists: false,
        },
        autoAccept: false,
      }),
    };

    steps.event = {
      decisions: [
        { itemKey: "liked-tracks#0", decision: { choose: "target-4" } },
      ],
    };
    steps.failOnce.add("write:liked-tracks:1");

    await expect(runTransfer(io, request)).rejects.toThrow("simulated crash");

    expect(liked.map((track) => track.id)).toEqual(["target-1"]);

    version = 1;

    const outcome = await runTransfer(io, request);

    expect(outcome.status).toBe("succeeded");
    expect(liked.map((track) => track.id)).toEqual([
      "target-1",
      "target-2",
      "target-3",
      "target-4",
    ]);
  });
});

describe("connection resolution", () => {
  it("refreshes a token that expires during a long transfer", async () => {
    let now = 0;
    let reads = 0;
    const connection = makeConnectionProvider(
      { id: "identity-1", externalUserId: "user-1", scopes: "read write" },
      async () => {
        reads += 1;

        return {
          accessToken: reads === 1 ? "old-token" : "new-token",
          expiresAtMs: reads === 1 ? now + 120_000 : now + 600_000,
        };
      },
      () => now,
    );

    expect((await connection()).accessToken).toBe("old-token");
    now = 30_000;
    expect((await connection()).accessToken).toBe("old-token");
    now = 61_000;
    expect((await connection()).accessToken).toBe("new-token");
    expect(reads).toBe(2);
  });
});

describe("connection resolution", () => {
  it("uses a refreshed token on a later IO call", async () => {
    let now = 0;
    let reads = 0;
    const tokens: string[] = [];
    const identity = {
      id: "identity-1",
      externalUserId: "user-1",
      scopes: "",
    };
    const connection = makeConnectionProvider(
      identity,
      async () => {
        reads += 1;

        return {
          accessToken: reads === 1 ? "old-token" : "new-token",
          expiresAtMs: reads === 1 ? now + 120_000 : now + 600_000,
        };
      },
      () => now,
    );
    const matcher: MatcherService = {
      match: (_track, target) => {
        tokens.push(target.connection.accessToken);

        const matched = targetTrack(sourceTrack("target-1", "Matched"));

        return Effect.succeed({
          status: "confident",
          confidence: 1,
          best: matched,
          candidates: [{ track: matched, score: 1 }],
          sourceKey: "source",
          cached: false,
        });
      },
    };
    const io = createTransferIo({
      jobId: "job-token",
      accountId: "account-1",
      snapshots: {
        put: async () => {},
        get: async () => undefined,
        cleanup: async () => {},
      },
      step: new FakeSteps(),
      publish: async () => {},
      storeItems: async () => {},
      source: {
        kind: "service",
        service: "soundcloud",
        library: {
          playlists: () => Stream.empty,
          playlistItems: () => Stream.empty,
          likedTracks: () => Stream.empty,
          savedAlbums: () => Stream.empty,
          followedArtists: () => Stream.empty,
        },
        connection,
        selection: {
          playlists: [],
          likedTracks: false,
          savedAlbums: false,
          followedArtists: false,
        },
      },
      target: {
        service: fakeService("spotify", {
          catalog: Option.some({
            supportsIsrc: false,
            byIsrc: () => Effect.succeed(Option.none<TrackRef>()),
            search: () => Stream.empty,
          }),
        }),
        connection,
      },
      matcher,
      isCancelled: async () => false,
      writeReport: async () => null,
    });

    await io.match(sourceTrack("1", "One"));
    now = 61_000;
    await io.match(sourceTrack("2", "Two"));

    expect(tokens).toEqual(["old-token", "new-token"]);
  });
});

describe("archive restores", () => {
  it("keeps two playlists with the same name separate", async () => {
    const steps = new FakeSteps();
    const values = new Map<string, Schema.Json>();
    const snapshots = {
      put: async (key: string, value: unknown) => {
        values.set(key, structuredClone(value) as Schema.Json);
      },
      get: async (key: string) => {
        const value = values.get(key);

        return value === undefined ? undefined : structuredClone(value);
      },
      cleanup: async () => values.clear(),
    };
    const created: { readonly id: string; readonly name: string; tracks: TrackRef[] }[] = [];
    const writer: LibraryWriter = {
      createPlaylist: (_connection, playlist) => {
        const createdPlaylist = {
          id: `created-${created.length + 1}`,
          name: playlist.name,
          tracks: [] as TrackRef[],
        };

        created.push(createdPlaylist);

        return Effect.succeed({
          service: "spotify" as const,
          id: createdPlaylist.id,
          name: playlist.name,
          description: playlist.description ?? null,
          public: false,
          collaborative: false,
          ownedByUser: true,
          trackCount: 0,
          imageUrl: null,
          url: `https://spotify.test/playlist/${createdPlaylist.id}`,
        });
      },
      addToPlaylist: (_connection, playlistId, tracks) =>
        Effect.sync(() => {
          created.find((playlist) => playlist.id === playlistId)?.tracks.push(...tracks);
        }),
      likeTracks: () => Effect.void,
      saveAlbums: () => Effect.void,
      followArtists: () => Effect.void,
    };
    const archive = {
      format: "spotistats-archive",
      version: 1,
      source: { service: "spotify" },
      playlists: [
        {
          name: "Chill",
          description: null,
          public: false,
          tracks: [
            {
              service: "spotify",
              id: "a",
              title: "First",
              artists: ["Artist"],
              album: null,
              durationMs: 1_000,
            },
          ],
        },
        {
          name: "Chill",
          description: null,
          public: false,
          tracks: [
            {
              service: "spotify",
              id: "b",
              title: "Second",
              artists: ["Artist"],
              album: null,
              durationMs: 1_000,
            },
          ],
        },
      ],
    };
    // A tiny R2 stand-in: the archive read only needs get().json().
    // oxlint-disable-next-line quality/no-chained-type-assertions -- a partial R2 binding is enough for the archive read
    const bucket = {
      get: async () => ({ json: async () => archive }),
    } as unknown as R2Bucket;
    const io = createTransferIo({
      jobId: "job-archive",
      accountId: "account-1",
      snapshots,
      step: steps,
      publish: async () => {},
      storeItems: async () => {},
      source: {
        kind: "archive",
        bucket,
        accountId: "account-1",
        uploadId: "upload-1",
        selection: {
          playlists: "all",
          likedTracks: false,
          savedAlbums: false,
          followedArtists: false,
        },
      },
      target: {
        service: fakeService("spotify", { libraryWrite: Option.some(writer) }),
        connection: async () => ({
          identityId: "identity-2",
          externalUserId: "spotify-user",
          accessToken: "token",
          scopes: [],
        }),
      },
      matcher: {
        match: () => Effect.die("the archive test never matches"),
      },
      isCancelled: async () => false,
      writeReport: async () => null,
    });

    const outcome = await runTransfer(io, {
      accountId: "account-1",
      jobId: "job-archive",
      params: params({
        source: { type: "archive", uploadId: "upload-1" },
        items: {
          playlists: "all",
          likedTracks: false,
          savedAlbums: false,
          followedArtists: false,
        },
      }),
    });

    expect(outcome.status).toBe("succeeded");
    expect(created.map((playlist) => playlist.name)).toEqual(["Chill", "Chill"]);
    expect(created.map((playlist) => playlist.tracks.map((track) => track.title))).toEqual([
      ["First"],
      ["Second"],
    ]);
    expect(steps.cache.has("write:playlist:archive-0:Chill:create")).toBe(
      true,
    );
    expect(steps.cache.has("write:playlist:archive-1:Chill:create")).toBe(
      true,
    );
  });
});

describe("the transfer run", () => {
  it("moves a playlist and its tracks in order", async () => {
    const world = makeWorld(
      source({
        playlists: [
          playlist("p1", "Mix", [
            libraryTrack("1", "One"),
            libraryTrack("2", "Two"),
            libraryTrack("3", "Three"),
          ]),
        ],
      }),
    );

    const outcome = await run(world);

    expect(outcome.status).toBe("succeeded");
    expect(world.target.playlists).toHaveLength(1);
    expect(world.target.playlists[0]).toMatchObject({
      name: "Mix",
      description: "A source description",
      isPublic: false,
    });
    expect(world.target.playlists[0]?.tracks.map((track) => track.id)).toEqual([
      "target-1",
      "target-2",
      "target-3",
    ]);
    expect(world.steps.cache.has("match:0")).toBe(true);
    expect(world.steps.cache.has("write:playlist:p1:0")).toBe(true);
    expect(world.steps.cache.has("write:playlist:p1:1")).toBe(true);

    const done = doneEvent(world);

    expect(done?.result).toMatchObject({
      added: 3,
      skipped: 0,
      failed: 0,
      reportUrl: "/api/jobs/job-1/report",
    });
    expect(world.reports[0]).toContain("target,status,title,artists");
  });

  it("marks a copy of somebody else's playlist as copied", async () => {
    const world = makeWorld(
      source({
        playlists: [playlist("p1", "Mix", [libraryTrack("1")], false)],
      }),
    );

    await run(world);

    expect(world.target.playlists[0]?.description).toBe(
      "Copied by Spotistats from SoundCloud",
    );
  });

  it("pauses for review and writes the chosen candidate", async () => {
    const world = makeWorld(
      source({
        playlists: [],
        likedTracks: [libraryTrack("1", "Maybe"), libraryTrack("2", "Sure")],
      }),
      {
        match: (track) =>
          track.title === "Maybe"
            ? {
                status: "review",
                best: targetTrack(track),
                candidates: [targetTrack(track)],
              }
            : {
                status: "confident",
                best: targetTrack(track),
                candidates: [targetTrack(track)],
              },
      },
    );

    world.steps.event = {
      decisions: [{ itemKey: "liked-tracks#0", decision: { choose: "target-1" } }],
    };

    const outcome = await run(world, {
      items: {
        playlists: [],
        likedTracks: true,
        savedAlbums: false,
        followedArtists: false,
      },
      autoAccept: false,
    });

    expect(outcome.status).toBe("succeeded");
    expect(world.events.some((event) => event.type === "needs_review")).toBe(true);
    expect(world.target.liked.map((track) => track.id)).toEqual([
      "target-2",
      "target-1",
    ]);
  });

  it("fails when the review leaves a row undecided", async () => {
    const world = makeWorld(
      source({
        playlists: [],
        likedTracks: [libraryTrack("1", "Maybe")],
      }),
      {
        match: (track) => ({
          status: "review",
          best: targetTrack(track),
          candidates: [targetTrack(track)],
        }),
      },
    );

    world.steps.event = { decisions: [] };

    const outcome = await run(world, {
      items: {
        playlists: [],
        likedTracks: true,
        savedAlbums: false,
        followedArtists: false,
      },
      autoAccept: false,
    });

    expect(outcome.status).toBe("failed");
    expect(world.target.liked).toEqual([]);
  });

  it("auto-accepts a review suggestion and skips a missing row", async () => {
    const world = makeWorld(
      source({
        playlists: [],
        likedTracks: [libraryTrack("1", "Maybe"), libraryTrack("2", "Gone")],
      }),
      {
        match: (track) =>
          track.title === "Maybe"
            ? {
                status: "review",
                best: targetTrack(track),
                candidates: [targetTrack(track)],
              }
            : { status: "missing", best: null, candidates: [] },
      },
    );

    const outcome = await run(world, {
      items: {
        playlists: [],
        likedTracks: true,
        savedAlbums: false,
        followedArtists: false,
      },
      autoAccept: true,
    });

    expect(outcome.status).toBe("succeeded");
    expect(world.events.some((event) => event.type === "needs_review")).toBe(false);
    expect(world.target.liked.map((track) => track.id)).toEqual(["target-1"]);
    expect(doneEvent(world)?.result).toMatchObject({
      added: 1,
      skipped: 1,
      failed: 0,
    });
  });

  it("stops at the first cancelled write and keeps what already landed", async () => {
    const world = makeWorld(
      source({
        playlists: [playlist("p1", "Mix", [libraryTrack("1")])],
        likedTracks: [libraryTrack("2")],
      }),
      { cancelAfter: 2 },
    );

    const outcome = await run(world, {
      items: {
        playlists: "all",
        likedTracks: true,
        savedAlbums: false,
        followedArtists: false,
      },
    });

    expect(outcome.status).toBe("cancelled");
    expect(world.target.playlists).toHaveLength(1);
    expect(world.target.liked).toEqual([]);
    expect(doneEvent(world)).toBe(null);
  });

  it("resumes after a crash without writing a batch twice", async () => {
    const tracks = Array.from({ length: 8 }, (_, index) =>
      libraryTrack(String(index + 1)),
    );
    const world = makeWorld(
      source({ playlists: [], likedTracks: tracks }),
      { writeBatchSize: 2 },
    );
    const request = {
      items: {
        playlists: [] as string[],
        likedTracks: true,
        savedAlbums: false,
        followedArtists: false,
      },
    };

    world.steps.failOnce.add("write:liked-tracks:3");

    await expect(run(world, request)).rejects.toThrow("simulated crash");

    expect(world.target.liked).toHaveLength(6);

    const outcome = await run(world, request);

    expect(outcome.status).toBe("succeeded");
    expect(world.target.liked).toHaveLength(8);
    expect(new Set(world.target.liked.map((track) => track.id)).size).toBe(8);
  });

  it("creates one playlist when the first add waits for quota", async () => {
    const world = makeWorld(
      source({
        playlists: [
          playlist("p1", "Mix", [libraryTrack("1"), libraryTrack("2")]),
        ],
      }),
      { writeBatchSize: 1 },
    );

    world.target.quotaAddOnce = true;

    const outcome = await run(world);

    expect(outcome.status).toBe("succeeded");
    expect(world.target.playlists).toHaveLength(1);
    expect(world.target.playlists[0]?.tracks.map((track) => track.id)).toEqual([
      "target-1",
      "target-2",
    ]);
    expect(world.steps.cache.has("write:playlist:p1:create")).toBe(true);
    expect(world.steps.cache.has("write:playlist:p1:0:retry1")).toBe(true);
  });

  it("writes liked songs oldest first so the target order matches", async () => {
    const world = makeWorld(
      source({
        playlists: [],
        likedTracks: [
          libraryTrack("3", "Newest"),
          libraryTrack("2", "Middle"),
          libraryTrack("1", "Oldest"),
        ],
      }),
      { writeBatchSize: 2 },
    );

    await run(world, {
      items: {
        playlists: [],
        likedTracks: true,
        savedAlbums: false,
        followedArtists: false,
      },
    });

    expect(world.target.liked.map((track) => track.id)).toEqual([
      "target-1",
      "target-2",
      "target-3",
    ]);
  });

  it("waits out a quota pause and retries the same write", async () => {
    const world = makeWorld(
      source({
        playlists: [],
        likedTracks: [libraryTrack("1"), libraryTrack("2")],
      }),
    );

    world.target.quotaOnce = true;

    const outcome = await run(world, {
      items: {
        playlists: [],
        likedTracks: true,
        savedAlbums: false,
        followedArtists: false,
      },
    });

    expect(outcome.status).toBe("succeeded");
    expect(
      world.events.some((event) => event.type === "quota_wait"),
    ).toBe(true);
    expect(world.steps.sleeps).toEqual([
      { name: "quota:write:liked-tracks:0:0", ms: 4_000 },
    ]);
    expect(world.steps.cache.has("write:liked-tracks:0:retry1")).toBe(true);
    expect(world.target.liked).toHaveLength(2);
  });

  it("waits out a quota pause while resolving an album", async () => {
    const album: AlbumRef = {
      service: "soundcloud",
      id: "album-source-1",
      title: "The Album",
      artists: ["The Artist"],
    };
    const world = makeWorld(source({ savedAlbums: [album] }));

    world.target.quotaAlbumOnce = true;

    const outcome = await run(world, {
      items: {
        playlists: [],
        likedTracks: false,
        savedAlbums: true,
        followedArtists: false,
      },
    });

    expect(outcome.status).toBe("succeeded");
    expect(
      world.events.some((event) => event.type === "quota_wait"),
    ).toBe(true);
    expect(world.steps.sleeps).toEqual([
      { name: "quota:write:saved-albums:0:0", ms: 4_000 },
    ]);
    expect(world.target.albums.map((written) => written.id)).toEqual([
      "album-The Album",
    ]);
  });

  it("marks the rows of a failed write so a retry can find them", async () => {
    const world = makeWorld(
      source({
        playlists: [],
        likedTracks: [libraryTrack("1"), libraryTrack("2")],
      }),
    );

    world.target.failLikedOnce = true;

    const outcome = await run(world, {
      items: {
        playlists: [],
        likedTracks: true,
        savedAlbums: false,
        followedArtists: false,
      },
    });

    expect(outcome.status).toBe("succeeded");
    expect(doneEvent(world)?.result).toMatchObject({ added: 0, failed: 2 });
    expect(
      world.stored
        .filter((row) => row.status === "failed")
        .map((row) => row.itemKey),
    ).toEqual(["liked-tracks#0", "liked-tracks#1"]);
  });

  it("retries only the failed rows into the existing playlist", async () => {
    const world = makeWorld(source({ playlists: [], likedTracks: [] }));

    world.target.playlists.push({
      id: "created-existing",
      name: "Mix",
      description: null,
      isPublic: false,
      tracks: [],
    });

    const outcome = await run(world, {
      retry: {
        playlists: [
          {
            key: "playlist:p1",
            name: "Mix",
            url: "https://spotify.test/playlist/created-existing",
            targetId: "created-existing",
            tracks: [targetTrack(sourceTrack("1", "One"))],
          },
        ],
        likedTracks: [],
        savedAlbums: [],
        followedArtists: [],
      },
    });

    expect(outcome.status).toBe("succeeded");
    expect(world.target.playlists).toHaveLength(1);
    expect(world.target.playlists[0]?.tracks.map((track) => track.id)).toEqual([
      "target-1",
    ]);
    expect(world.steps.cache.has("match:0")).toBe(false);
    expect(doneEvent(world)?.result).toMatchObject({ added: 1, failed: 0 });
  });

  it("records a track the catalog could not match as failed", async () => {
    const world = makeWorld(
      source({
        playlists: [],
        likedTracks: [libraryTrack("1", "Broken")],
      }),
    );

    const outcome = await run(world, {
      items: {
        playlists: [],
        likedTracks: true,
        savedAlbums: false,
        followedArtists: false,
      },
    });

    expect(outcome.status).toBe("succeeded");
    expect(doneEvent(world)?.result).toMatchObject({
      added: 0,
      failed: 1,
    });
    expect(world.target.liked).toEqual([]);
  });
});

describe("transfer capability validation", () => {
  it("rejects saved albums for a target that cannot hold them", () => {
    const failure = validateTransfer(
      params({
        target: "youtube-music",
        items: {
          playlists: [],
          likedTracks: false,
          savedAlbums: true,
          followedArtists: false,
        },
      }),
      CAPABILITIES.soundcloud,
      CAPABILITIES["youtube-music"],
      { album: false, artist: false },
    );

    expect(failure).toEqual({
      kind: "unsupported",
      service: "youtube-music",
      capability: "saved albums",
    });
  });

  it("rejects albums when the target catalog cannot look them up", () => {
    const failure = validateTransfer(
      params({
        items: {
          playlists: [],
          likedTracks: false,
          savedAlbums: true,
          followedArtists: false,
        },
      }),
      CAPABILITIES.soundcloud,
      CAPABILITIES.spotify,
      { album: false, artist: false },
    );

    expect(failure).toEqual({
      kind: "unsupported",
      service: "spotify",
      capability: "saved albums",
    });
  });

  it("accepts a supported selection between two services", () => {
    const failure = validateTransfer(
      params(),
      CAPABILITIES.soundcloud,
      CAPABILITIES.spotify,
      { album: true, artist: true },
    );

    expect(failure).toBe(null);
  });

  it("treats an archive as readable for every category", () => {
    const failure = validateTransfer(
      params({
        source: { type: "archive", uploadId: "upload-1" },
        items: {
          playlists: "all",
          likedTracks: true,
          savedAlbums: true,
          followedArtists: true,
        },
      }),
      null,
      CAPABILITIES.spotify,
      { album: true, artist: true },
    );

    expect(failure).toBe(null);
  });

  it("rejects an empty selection", () => {
    const failure = validateTransfer(
      params({
        items: {
          playlists: [],
          likedTracks: false,
          savedAlbums: false,
          followedArtists: false,
        },
      }),
      CAPABILITIES.soundcloud,
      CAPABILITIES.spotify,
      { album: true, artist: true },
    );

    expect(failure).toEqual({
      kind: "invalid",
      message: "Choose at least one thing to transfer.",
    });
  });
});