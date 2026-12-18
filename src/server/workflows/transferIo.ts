import { Effect, Option, Schema, Stream } from "effect";

import {
  archiveFormat,
  legacyArchiveFormat,
  maxRestoreArchiveBytes,
} from "~/api/archive";
import type { JobEvent, JobItemInput } from "~/api/jobs";
import type { TransferItems } from "~/api/transfers";
import { ServiceId } from "~/api/services";
import { normalise, normaliseIsrc } from "~/lib/matching";

import type { MatcherService } from "../matching/matcher";
import type { StoredTrackLinks } from "../userStore/query";
import type {
  LibraryReader,
  MusicService,
  ServiceConnection,
} from "../services/MusicService";
import {
  AlbumRef,
  ArtistRef,
  LibraryTrack,
  PlaylistRef,
  TrackRef,
} from "../services/model";
import type {
  CreateResult,
  SourceLibrary,
  SourcePlaylist,
  SourceRead,
  TransferIo,
  TransferStep,
  WriteResult,
} from "./transferRun";

/**
 * The Workflows-facing half of a transfer.
 *
 * It turns the abstract operations in `transferRun.ts` into service and R2
 * calls. Each source category is read inside one named `read:<item>:0` step
 * and stored as an immutable snapshot, so a Workflow replay after a review
 * wait reuses the same library rather than reading a changed one. The item
 * writes are separately idempotent because each write batch is its own step.
 */

/** The archive schema T21's upload writes; only the transfer fields are read. */
const ArchiveTrack = Schema.Struct({
  ...TrackRef.fields,
  addedAt: Schema.optional(Schema.NullOr(Schema.String)),
});

const ArchivePlaylist = Schema.Struct({
  /** T21's archive may name a stable id; the name is the fallback key. */
  id: Schema.optional(Schema.String),
  name: Schema.String,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  public: Schema.optional(Schema.NullOr(Schema.Boolean)),
  collaborative: Schema.optional(Schema.NullOr(Schema.Boolean)),
  tracks: Schema.Array(ArchiveTrack),
});

const Archive = Schema.Struct({
  format: Schema.Literals([archiveFormat, legacyArchiveFormat]),
  version: Schema.Finite,
  source: Schema.optional(
    Schema.Struct({
      service: Schema.optional(ServiceId),
      displayName: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  playlists: Schema.optional(Schema.Array(ArchivePlaylist)),
  likedTracks: Schema.optional(Schema.Array(ArchiveTrack)),
  savedAlbums: Schema.optional(Schema.Array(AlbumRef)),
  followedArtists: Schema.optional(Schema.Array(ArtistRef)),
});

export type TransferArchive = typeof Archive.Type;

export interface ArchiveSource {
  readonly kind: "archive";
  readonly bucket: R2Bucket;
  readonly accountId: string;
  readonly uploadId: string;
  readonly selection: TransferItems;
}

export interface ServiceSource {
  readonly kind: "service";
  readonly service: string;
  readonly library: LibraryReader;
  /** Resolved per read, so a long transfer uses a refreshed access token. */
  readonly connection: () => Promise<ServiceConnection>;
  readonly selection: TransferItems;
}

export interface TransferTarget {
  readonly service: MusicService;
  /** Resolved per call, so a long transfer uses a refreshed access token. */
  readonly connection: () => Promise<ServiceConnection>;
}

/**
 * Where a source read is snapshotted for deterministic replays.
 *
 * A Workflow re-runs `run()` after every sleep and review wait. The source
 * library must therefore be read once, stored, and reloaded instead of hit
 * upstream again; a changed library would otherwise shift match batches and
 * write the wrong tracks.
 */
export type TransferSnapshotValue = Schema.Json | undefined;

export interface TransferSnapshots {
  put(key: string, value: unknown): Promise<void>;
  get(key: string): Promise<TransferSnapshotValue>;
  /** Removes this job's snapshots once the job reaches a terminal outcome. */
  cleanup(): Promise<void>;
}

export interface TransferIoDeps {
  readonly jobId: string;
  readonly accountId: string;
  readonly snapshots: TransferSnapshots;
  readonly step: TransferStep;
  readonly publish: (event: JobEvent) => Promise<void>;
  readonly storeItems: (items: readonly JobItemInput[]) => Promise<void>;
  readonly source: ServiceSource | ArchiveSource;
  readonly target: TransferTarget;
  readonly matcher: MatcherService;
  /**
   * The account's cross-reference for a source track, when the store has seen
   * it. Optional so a test or a fake can run without a UserStore.
   */
  readonly resolveStoredTrack?: (
    track: TrackRef,
  ) => Promise<StoredTrackLinks | null>;
  readonly isCancelled: () => Promise<boolean>;
  readonly writeReport: (csv: string) => Promise<string | null>;
  readonly now?: () => number;
}

/** How many rows a write step carries, from the target's batching style. */
export const writeBatchSize = (service: MusicService): number => {
  switch (service.capabilities.writeBatch) {
    case "single":
      // YouTube Music is one item per request, so one item per step is the
      // only boundary that makes a replay safe: a step that half-wrote a
      // batch could not be told apart from one that finished it.
      return 1;
    case "whole-list":
      // SoundCloud replaces a playlist with one PUT, but its likes and saves
      // are one call per item. One item per step keeps both replay-safe; the
      // whole-list shape is about request size, not atomicity.
      return 1;
    case "batch":
      return 100;
    case "none":
      return 1;
  }
};

class ReadPageFailure extends Schema.TaggedError<
  ReadPageFailure,
  { readonly brand: unique symbol }
>()("ReadPageFailure", {
  message: Schema.String,
}) {}

/**
 * Snapshot schema for the archive path; the service path stores each category
 * separately and composes the same shape.
 */
const SourcePlaylistSnapshot = Schema.Struct({
  playlist: PlaylistRef,
  tracks: Schema.Array(LibraryTrack),
});

const SourceLibrarySnapshot = Schema.Struct({
  source: Schema.String,
  playlists: Schema.Array(SourcePlaylistSnapshot),
  likedTracks: Schema.NullOr(Schema.Array(LibraryTrack)),
  savedAlbums: Schema.NullOr(Schema.Array(AlbumRef)),
  followedArtists: Schema.NullOr(Schema.Array(ArtistRef)),
});

const PlaylistSnapshot = Schema.Array(PlaylistRef);
const LibraryTrackSnapshot = Schema.Array(LibraryTrack);
const AlbumSnapshot = Schema.Array(AlbumRef);
const ArtistSnapshot = Schema.Array(ArtistRef);

const snapshotKey = (deps: TransferIoDeps, name: string): string =>
  `transfers/${deps.accountId}/${deps.jobId}/${name}.json`;

/** Reads a whole Effect stream into memory inside one Workflow step. */
const collect = <A>(
  stream: Stream.Stream<ReadonlyArray<A>, unknown>,
): Promise<ReadonlyArray<A>> =>
  Effect.runPromise(
    Stream.runCollect(stream).pipe(Effect.map((pages) => pages.flat())),
  );

const readSnapshot = async <S extends Schema.ConstraintDecoder<unknown>>(
  deps: TransferIoDeps,
  key: string,
  schema: S,
): Promise<S["Type"]> => {
  const value = await deps.snapshots.get(key);
  const decoded = Option.getOrNull(Schema.decodeOption(schema)(value));

  if (decoded === null) {
    throw new ReadPageFailure({
      message: `The transfer snapshot ${key} is missing or invalid.`,
    });
  }

  return decoded;
};

/**
 * Reads one category inside one named step and stores its snapshot.
 *
 * Workflows re-runs \`run()\` after every sleep and review wait. Fetching the
 * category here means the step cache answers a replay with the same snapshot
 * key, so the source library cannot change under a running transfer and no
 * upstream quota is spent again. A cached step never re-runs the callback.
 */
const snapshotCategory = async <S extends Schema.ConstraintDecoder<unknown>>(
  deps: TransferIoDeps,
  stepName: string,
  snapshotName: string,
  read: () => Promise<ReadonlyArray<unknown>>,
  schema: S,
): Promise<S["Type"]> => {
  const key = await deps.step.do(stepName, async () => {
    const value = await read();
    const snapshot = snapshotKey(deps, snapshotName);

    await deps.snapshots.put(snapshot, value);

    return snapshot;
  });

  return readSnapshot(deps, key, schema);
};

const failedRead = (message: string): SourceRead => ({
  kind: "failed",
  message,
});

/** The identity fields a connection needs; a stored row satisfies this. */
export interface ConnectionIdentity {
  readonly id: string;
  readonly externalUserId: string;
  readonly scopes: string;
}

export interface ConnectionToken {
  readonly accessToken: string;
  readonly expiresAtMs: number | null;
}

/**
 * Caches a connection until its token is within a minute of expiry.
 *
 * A transfer can outlive Spotify's hour; every IO call asks this provider, so
 * the first call after expiry refreshes instead of freezing the token the job
 * started with.
 */
export const makeConnectionProvider = (
  identity: ConnectionIdentity,
  readToken: () => Promise<ConnectionToken>,
  now: () => number = Date.now,
): (() => Promise<ServiceConnection>) => {
  let cached: {
    readonly token: ConnectionToken;
    readonly connection: ServiceConnection;
  } | null = null;

  return async () => {
    const at = now();
    const fresh =
      cached !== null &&
      (cached.token.expiresAtMs === null ||
        cached.token.expiresAtMs - 60_000 > at);

    if (cached !== null && fresh) return cached.connection;

    const token = await readToken();
    const connection: ServiceConnection = {
      identityId: identity.id,
      externalUserId: identity.externalUserId,
      accessToken: token.accessToken,
      scopes: identity.scopes.split(" ").filter((scope) => scope !== ""),
    };

    cached = { token, connection };

    return connection;
  };
};

/** The message carried by a tagged Effect failure, without losing its tag. */
const describe = (cause: unknown): string => {
  if (cause instanceof Error) return cause.message;

  if (typeof cause === "object" && cause !== null) {
    const value = cause as { readonly message?: unknown; readonly _tag?: unknown };

    if (typeof value.message === "string") return value.message;
    if (typeof value._tag === "string") return value._tag;
  }

  return String(cause);
};

/** The tag of an Effect failure, used to spot a quota pause. */
const failureTag = (cause: unknown): string | null => {
  if (typeof cause !== "object" || cause === null) return null;

  const value = cause as { readonly _tag?: unknown };

  return typeof value._tag === "string" ? value._tag : null;
};

const quotaResume = (cause: unknown): number | null => {
  if (typeof cause !== "object" || cause === null) return null;

  const value = cause as { readonly resetsAtMs?: unknown };

  return typeof value.resetsAtMs === "number" ? value.resetsAtMs : null;
};

const writeResult = (cause: unknown): WriteResult => {
  const tag = failureTag(cause);

  if (tag === "ServiceQuotaExhausted") {
    return {
      kind: "quota",
      resumesAtMs: quotaResume(cause) ?? Date.now() + 3_600_000,
    };
  }

  return { kind: "failed", message: describe(cause) };
};

const createResult = (cause: unknown): CreateResult => {
  const result = writeResult(cause);

  return result.kind === "ok"
    ? { kind: "failed", message: "The target returned an empty playlist." }
    : result;
};

const archiveLibrary = (
  archive: TransferArchive,
  selection: TransferItems,
): SourceLibrary => {
  const playlists: SourcePlaylist[] = (archive.playlists ?? [])
    .filter(
      (playlist) =>
        selection.playlists === "all" ||
        selection.playlists.includes(playlist.name) ||
        (playlist.id !== undefined &&
          selection.playlists.includes(playlist.id)),
    )
    .map((playlist, index) => {
      const ref: PlaylistRef = {
        service: archive.source?.service ?? "spotify",
        // An archive has no live ids. Names are not unique, so a positional
        // key keeps two "Chill" playlists from sharing rows and write steps;
        // the wizard still selects them by name through the filter above.
        id: playlist.id ?? `archive-${index}:${playlist.name}`,
        name: playlist.name,
        description: playlist.description ?? null,
        public: playlist.public ?? false,
        collaborative: playlist.collaborative ?? false,
        ownedByUser: true,
        trackCount: playlist.tracks.length,
        imageUrl: null,
        url: null,
      };

      return {
        playlist: ref,
        tracks: playlist.tracks.map(
          (track): LibraryTrack => ({
            track: {
              service: track.service,
              id: track.id,
              isrc: track.isrc ?? null,
              title: track.title,
              artists: [...track.artists],
              album: track.album ?? null,
              durationMs: track.durationMs ?? null,
              imageUrl: track.imageUrl ?? null,
              url: track.url ?? null,
            },
            addedAt: track.addedAt ?? null,
          }),
        ),
      };
    });

  return {
    source: archive.source?.service ?? "archive",
    playlists,
    likedTracks:
      selection.likedTracks
        ? (archive.likedTracks ?? []).map(
            (track): LibraryTrack => ({
              track: {
                service: track.service,
                id: track.id,
                isrc: track.isrc ?? null,
                title: track.title,
                artists: [...track.artists],
                album: track.album ?? null,
                durationMs: track.durationMs ?? null,
                imageUrl: track.imageUrl ?? null,
                url: track.url ?? null,
              },
              addedAt: track.addedAt ?? null,
            }),
          )
        : null,
    savedAlbums: selection.savedAlbums ? (archive.savedAlbums ?? []) : null,
    followedArtists: selection.followedArtists
      ? (archive.followedArtists ?? [])
      : null,
  };
};

const readArchive = async (
  deps: TransferIoDeps & { readonly source: ArchiveSource },
): Promise<SourceRead> => {
  const key = `uploads/${deps.source.accountId}/${deps.source.uploadId}`;

  try {
    const snapshot = await deps.step.do("read:archive:0", async () => {
      const object = await deps.source.bucket.get(key);

      if (object === null) {
        throw new ReadPageFailure({
          message: "That backup file is no longer available.",
        });
      }

      // `object.json()` parses the whole document in memory. The upload route
      // stores uncompressed JSON, so this is the same cap it enforced; a file
      // that slipped past it must not reach the parser.
      if (object.size > maxRestoreArchiveBytes) {
        throw new ReadPageFailure({
          message: `That backup is larger than ${Math.round(
            maxRestoreArchiveBytes / (1024 * 1024),
          )} MB and cannot be restored.`,
        });
      }

      const decoded = Schema.decodeUnknownOption(Archive)(await object.json());

      if (Option.isNone(decoded)) {
        throw new ReadPageFailure({
          message:
            "That file is not an Everyplay archive this build can read.",
        });
      }

      const library = archiveLibrary(decoded.value, deps.source.selection);
      const snapshotKeyValue = snapshotKey(deps, "archive");

      await deps.snapshots.put(snapshotKeyValue, library);

      return snapshotKeyValue;
    });

    return {
      kind: "ok",
      library: await readSnapshot(deps, snapshot, SourceLibrarySnapshot),
    };
  } catch (cause) {
    return failedRead(`The backup file could not be read: ${describe(cause)}`);
  }
};

/**
 * Reads a service library, one category at a time, each from its snapshot.
 *
 * The playlists must be listed before their items, so the list is read first;
 * when the person selected specific playlists the other lists are not read at
 * all. Each category is one step, which keeps a replay from re-reading it.
 */
const readService = async (
  deps: TransferIoDeps & { readonly source: ServiceSource },
): Promise<SourceRead> => {
  const { source } = deps;
  const { selection, library } = source;

  try {
    const playlists = await snapshotCategory(
      deps,
      "read:playlists:0",
      "playlists",
      async () => collect(library.playlists(await source.connection())),
      PlaylistSnapshot,
    );
    const selected = playlists.filter(
      (playlist) =>
        selection.playlists === "all" ||
        selection.playlists.includes(playlist.id) ||
        selection.playlists.includes(playlist.name),
    );
    const readPlaylists: SourcePlaylist[] = [];

    for (const playlist of selected) {
      const tracks = await snapshotCategory(
        deps,
        `read:playlist:${playlist.id}:0`,
        `playlist-${encodeURIComponent(playlist.id)}`,
        async () =>
          collect(
            library.playlistItems(await source.connection(), playlist.id).pipe(
              Stream.map((page) =>
                page.map(
                  (entry): LibraryTrack => ({
                    track: entry.track,
                    addedAt: entry.addedAt,
                  }),
                ),
              ),
            ),
          ),
        LibraryTrackSnapshot,
      );

      readPlaylists.push({ playlist, tracks });
    }

    const likedTracks = selection.likedTracks
      ? await snapshotCategory(
          deps,
          "read:liked-tracks:0",
          "liked-tracks",
          async () =>
            collect(
              library.likedTracks(await source.connection()).pipe(
                Stream.map((page) =>
                  page.map(
                    (entry): LibraryTrack => ({
                      track: entry.track,
                      addedAt: entry.addedAt,
                    }),
                  ),
                ),
              ),
            ),
          LibraryTrackSnapshot,
        )
      : null;

    const savedAlbums = selection.savedAlbums
      ? await snapshotCategory(
          deps,
          "read:saved-albums:0",
          "saved-albums",
          async () => collect(library.savedAlbums(await source.connection())),
          AlbumSnapshot,
        )
      : null;

    const followedArtists = selection.followedArtists
      ? await snapshotCategory(
          deps,
          "read:followed-artists:0",
          "followed-artists",
          async () =>
            collect(library.followedArtists(await source.connection())),
          ArtistSnapshot,
        )
      : null;

    return {
      kind: "ok",
      library: {
        source: source.service,
        playlists: readPlaylists,
        likedTracks,
        savedAlbums,
        followedArtists,
      },
    };
  } catch (cause) {
    return failedRead(`The source library could not be read: ${describe(cause)}`);
  }
};
const toConnectionScopes = (scopes: readonly string[]): readonly string[] =>
  scopes.filter((scope) => scope !== "");

const runWrite = async (
  call: () => Promise<void>,
): Promise<WriteResult> => {
  try {
    await call();
    return { kind: "ok" };
  } catch (cause) {
    return writeResult(cause);
  }
};

/**
 * A target track rebuilt from the store's own ref, so a known mapping needs no
 * catalog call. The metadata comes from the source because the store only
 * keeps ids and URLs; the id and URL are the target's, which is what the
 * writer needs.
 */
const directTargetRef = (
  track: TrackRef,
  target: ServiceId,
  links: StoredTrackLinks,
): TrackRef | null => {
  const ref = links.refs.find(
    (candidate) =>
      candidate.service === target && candidate.id.trim() !== "",
  );

  if (ref === undefined) return null;

  return {
    service: target,
    id: ref.id,
    isrc:
      normaliseIsrc(track.isrc) !== null
        ? (track.isrc ?? null)
        : links.isrc,
    title: track.title,
    artists: track.artists,
    album: track.album ?? null,
    durationMs: track.durationMs ?? null,
    imageUrl: track.imageUrl ?? null,
    url: ref.url,
  };
};

/** Adds the store's ISRC only when the source track does not already have one. */
const withStoredIsrc = (
  track: TrackRef,
  links: StoredTrackLinks,
): TrackRef => {
  if (normaliseIsrc(track.isrc) !== null) return track;

  const isrc = normaliseIsrc(links.isrc);

  if (isrc === null) return track;

  return { ...track, isrc: links.isrc };
};

export const createTransferIo = (deps: TransferIoDeps): TransferIo => {
  const now = deps.now ?? Date.now;
  const write = deps.target.service.libraryWrite;
  const catalog = deps.target.service.catalog;

  const noWriter = (): WriteResult => ({
    kind: "failed",
    message: `${deps.target.service.id} cannot write this part of its library.`,
  });

  return {
    step: deps.step,
    targetService: deps.target.service.id,
    writeBatchSize: writeBatchSize(deps.target.service),
    publish: deps.publish,
    storeItems: deps.storeItems,
    readSource: () =>
      deps.source.kind === "archive"
        ? readArchive({ ...deps, source: deps.source })
        : readService({ ...deps, source: deps.source }),
    match: async (track) => {
      let links: StoredTrackLinks | null = null;

      if (deps.resolveStoredTrack !== undefined && track.id.trim() !== "") {
        try {
          links = await deps.resolveStoredTrack(track);
        } catch {
          // The lookup is an enrichment, not a new failure path: a store
          // outage, an archive track the store never saw, or a retry with a
          // stale id all fall through to the normal matcher.
          links = null;
        }
      }

      if (links !== null) {
        const direct = directTargetRef(track, deps.target.service.id, links);

        // The store already linked this exact source track to the target, so
        // the answer is exact and must not spend a catalog call.
        if (direct !== null) {
          return {
            kind: "ok",
            outcome: {
              status: "confident",
              best: direct,
              candidates: [direct],
            },
          };
        }
      }

      // A target with no catalog (Last.fm) writes by title and artist, not by
      // id, so the source track is already the match; there is nothing to
      // search and no id to look up.
      if (Option.isNone(catalog)) {
        const matched: TrackRef = {
          ...track,
          service: deps.target.service.id,
          id: "",
        };

        return {
          kind: "ok",
          outcome: {
            status: "confident",
            best: matched,
            candidates: [matched],
          },
        };
      }

      const subject = links === null ? track : withStoredIsrc(track, links);

      try {
        const connection = await deps.target.connection();
        const result = await Effect.runPromise(
          deps.matcher.match(subject, {
            service: deps.target.service.id,
            connection: {
              ...connection,
              scopes: toConnectionScopes(connection.scopes),
            },
          }),
        );

        return {
          kind: "ok",
          outcome: {
            status: result.status,
            best: result.best,
            candidates: result.candidates.map((option) => option.track),
          },
        };
      } catch (cause) {
        const tag = failureTag(cause);

        if (tag === "ServiceQuotaExhausted") {
          return {
            kind: "quota",
            resumesAtMs: quotaResume(cause) ?? now() + 3_600_000,
          };
        }

        return { kind: "failed", message: describe(cause) };
      }
    },
    createPlaylist: async (name, description, isPublic) => {
      if (Option.isNone(write)) {
        return {
          kind: "failed",
          message: `${deps.target.service.id} cannot create playlists.`,
        };
      }

      try {
        const connection = await deps.target.connection();
        const created = await Effect.runPromise(
          write.value.createPlaylist(connection, {
            name,
            description: description ?? undefined,
            public: isPublic,
          }),
        );

        return {
          kind: "ok",
          playlist: { playlistId: created.id, url: created.url ?? null },
        };
      } catch (cause) {
        return createResult(cause);
      }
    },
    addToPlaylist: (playlistId, tracks) =>
      Option.isNone(write)
        ? Promise.resolve(noWriter())
        : runWrite(async () => {
            const connection = await deps.target.connection();

            await Effect.runPromise(
              write.value.addToPlaylist(connection, playlistId, tracks),
            );
          }),
    likeTracks: (tracks) =>
      Option.isNone(write)
        ? Promise.resolve(noWriter())
        : runWrite(async () => {
            const connection = await deps.target.connection();

            await Effect.runPromise(
              write.value.likeTracks(connection, tracks),
            );
          }),
    saveAlbums: (albums) =>
      Option.isNone(write)
        ? Promise.resolve(noWriter())
        : runWrite(async () => {
            const connection = await deps.target.connection();

            await Effect.runPromise(write.value.saveAlbums(connection, albums));
          }),
    followArtists: (artists) =>
      Option.isNone(write)
        ? Promise.resolve(noWriter())
        : runWrite(async () => {
            const connection = await deps.target.connection();

            await Effect.runPromise(
              write.value.followArtists(connection, artists),
            );
          }),
    resolveAlbum: async (album) => {
      if (Option.isNone(catalog)) return { kind: "ok", album: null };

      try {
        const connection = await deps.target.connection();
        const upc =
          album.upc === undefined || album.upc === null || album.upc === ""
            ? null
            : album.upc;
        const byUpc =
          upc !== null && catalog.value.albumByUpc !== undefined
            ? await Effect.runPromise(
                catalog.value.albumByUpc(connection, upc),
              )
            : Option.none<AlbumRef>();

        if (Option.isSome(byUpc)) {
          return { kind: "ok", album: byUpc.value };
        }

        if (catalog.value.albumSearch === undefined) {
          return { kind: "ok", album: null };
        }

        const found = await Effect.runPromise(
          catalog.value.albumSearch(connection, {
            title: album.title,
            artist: album.artists[0] ?? "",
          }),
        );

        return { kind: "ok", album: Option.getOrNull(found) };
      } catch (cause) {
        // A quota pause is not a missing album: the run sleeps until the reset
        // and retries instead of reporting every remaining album as no-match.
        if (failureTag(cause) === "ServiceQuotaExhausted") {
          return {
            kind: "quota",
            resumesAtMs: quotaResume(cause) ?? now() + 3_600_000,
          };
        }

        // Any other lookup failure is a failed album in the report; it must not
        // stop the other albums or turn into a workflow failure.
        return { kind: "ok", album: null };
      }
    },
    resolveArtist: async (artist) => {
      if (Option.isNone(catalog) || catalog.value.artistSearch === undefined) {
        return { kind: "ok", artist: null };
      }

      try {
        const connection = await deps.target.connection();
        const found = await Effect.runPromise(
          catalog.value.artistSearch(connection, artist.name),
        );

        return { kind: "ok", artist: Option.getOrNull(found) };
      } catch (cause) {
        const tag = failureTag(cause);

        if (tag === "ServiceQuotaExhausted") {
          return {
            kind: "quota",
            resumesAtMs: quotaResume(cause) ?? now() + 3_600_000,
          };
        }

        return { kind: "ok", artist: null };
      }
    },
    writeReport: async (csv) => {
      try {
        return await deps.writeReport(csv);
      } catch (cause) {
        console.error(`Could not write the transfer report for ${deps.jobId}`, cause);

        return null;
      }
    },
    isCancelled: deps.isCancelled,
    cleanupSnapshots: () => deps.snapshots.cleanup(),
    now,
  };
};

/** Names an archive's playlist the way the wizard does. */
export const archivePlaylistName = (name: string): string => normalise(name);