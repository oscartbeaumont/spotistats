/**
 * Builds a local legacy database for the T37 rehearsal (MIGRATION.md, "Before
 * the day" step 2).
 *
 * It writes straight into the local D1 SQLite file that `cf dev` uses, so a
 * full-size run costs no Worker request and no remote access. Run it with the
 * dev server stopped:
 *
 *   pnpm db:migrate:local
 *   node scripts/legacy-fixture.ts                 # 450 users, 1.3M listens
 *   node scripts/legacy-fixture.ts --users 45 --listens 130000 --big 7000
 *
 * The defaults mirror production's shape: 450 users (139 disabled), 1.3M
 * listens across 197k tracks, one user with 70k plays, realistic durations,
 * null album names, multi-artist strings and repeated timestamps.
 *
 * It only touches the legacy `spotify_*` tables. A rehearsal account in the new
 * tables is left alone: re-running a migration is expected to be a no-op.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const stateDir = join(repoRoot, ".cloudflare", "state", "v3", "d1", "miniflare-D1DatabaseObject");

interface Options {
  readonly db: string | null;
  readonly users: number;
  readonly listens: number;
  readonly bigUserListens: number;
}

const usage = `Usage: node scripts/legacy-fixture.ts [options]

  --db <path>      Local D1 SQLite file (default: discovered under .cloudflare/state)
  --users <n>      Number of legacy users (default: 450)
  --listens <n>    Total listens, including the big user (default: 1300000)
  --big <n>        The single heavy user's listens (default: 70000)
  --help           Show this text

The script clears the legacy tables before writing, so a rehearsal starts from
the same data every time.`;

const integerArg = (name: string, fallback: number): number => {
  const index = process.argv.indexOf(`--${name}`);

  if (index === -1) return fallback;

  const value = Number(process.argv[index + 1]);

  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`--${name} needs a positive integer`);
  }

  return value;
};

const stringArg = (name: string): string | null => {
  const index = process.argv.indexOf(`--${name}`);

  return index === -1 ? null : (process.argv[index + 1] ?? null);
};

const parseOptions = (): Options => {
  const users = integerArg("users", 450);
  const listens = integerArg("listens", 1_300_000);
  const bigUserListens = integerArg("big", 70_000);

  if (users < 1) throw new Error("--users must be at least 1");
  if (listens < users) throw new Error("--listens must cover at least one play per user");
  if (bigUserListens > listens) throw new Error("--big cannot exceed --listens");

  return { db: stringArg("db"), users, listens, bigUserListens };
};

const hasLegacyTables = (db: DatabaseSync): boolean =>
  db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'spotify_tracking_users'",
    )
    .get() !== undefined;

/** Finds the D1 file the local worker uses; metadata.sqlite is not it. */
const discoverDatabase = (): string => {
  let entries: string[];

  try {
    entries = readdirSync(stateDir);
  } catch {
    throw new Error(
      `No local D1 state at ${stateDir}. Run \`pnpm db:migrate:local\` first.`,
    );
  }

  for (const entry of entries) {
    if (!entry.endsWith(".sqlite") || entry === "metadata.sqlite") continue;

    const path = join(stateDir, entry);
    const db = new DatabaseSync(path);

    try {
      if (hasLegacyTables(db)) return path;
    } finally {
      db.close();
    }
  }

  throw new Error(
    `No local D1 database under ${stateDir} has the legacy tables. Run \`pnpm db:migrate:local\` first.`,
  );
};

/** The same 0001/0002 migrations the repository ships, for a fresh state. */
const applyLegacySchema = (db: DatabaseSync) => {
  for (const migration of [
    "0001_spotify_tracking.sql",
    "0002_colossal_selene.sql",
  ]) {
    db.exec(readFileSync(join(repoRoot, "migrations", migration), "utf8"));
  }
};

/** Deterministic PRNG, so the same flags produce the same fixture. */
const makeRandom = (seed: number) => {
  let state = seed >>> 0;

  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;

    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const artists = [
  "Aurora Vale",
  "Kite Theory",
  "Paper Cranes",
  "Low Tide Club",
  "Marta Ives",
  "The Quiet Hours",
  "Neon Orchard",
  "Salt & Static",
  "Harbour Lights",
  "Juniper Row",
  "Echo Lake",
  "The Slow Parade",
  "Mira Sol",
  "Glass Animals",
  "Northbound",
  "Sunday Drivers",
  "Velvet Morning",
  "Blue Arcade",
  "Tiny Fires",
  "Rosa Lane",
];

const displayNames = [
  "Ada",
  "Ben",
  "Cleo",
  "Dev",
  "Elin",
  "Finn",
  "Gia",
  "Hugo",
  "Iris",
  "Jon",
  null,
];

const pick = <A>(values: ReadonlyArray<A>, random: () => number): A =>
  values[Math.floor(random() * values.length)] as A;

const artistNames = (random: () => number): string | null => {
  const roll = random();
  const primary = pick(artists, random);

  if (roll < 0.08) return null;
  if (roll < 0.55) return primary;
  if (roll < 0.9) return `${primary}, ${pick(artists, random)}`;

  return `${primary}, ${pick(artists, random)}, ${pick(artists, random)}`;
};

const countUsers = (options: Options): number[] => {
  if (options.users === 1) return [options.listens];

  const remaining = options.listens - options.bigUserListens;
  const perUser = Math.floor(remaining / (options.users - 1));
  const extra = remaining % (options.users - 1);

  return [
    options.bigUserListens,
    ...Array.from(
      { length: options.users - 1 },
      (_, index) => perUser + (index < extra ? 1 : 0),
    ),
  ];
};

const main = () => {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(usage);
    return;
  }

  const options = parseOptions();
  const path = options.db ?? discoverDatabase();
  const db = new DatabaseSync(path);
  const random = makeRandom(37);
  const now = Date.now();
  const started = Date.now();

  try {
    if (!hasLegacyTables(db)) applyLegacySchema(db);

    db.exec("BEGIN");
    db.exec(
      `DELETE FROM spotify_listens;
       DELETE FROM spotify_sync_state;
       DELETE FROM spotify_tokens;
       DELETE FROM spotify_tracking_users;
       DELETE FROM spotify_tracks;`,
    );
    db.exec("COMMIT");

    const trackCount = Math.max(1_000, Math.min(197_000, Math.floor(options.listens / 6)));
    const counts = countUsers(options);

    db.exec("BEGIN");

    const insertTrack = db.prepare(
      `INSERT INTO spotify_tracks
         (spotify_track_id, name, album_name, artist_names, duration_ms, uri,
          external_url, image_url, raw_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (let index = 0; index < trackCount; index += 1) {
      const id = `fixture-track-${String(index + 1).padStart(6, "0")}`;
      const duration =
        random() < 0.02 ? null : 60_000 + Math.floor(random() * 300_000);

      insertTrack.run(
        id,
        `Fixture Track ${index + 1}`,
        random() < 0.1 ? null : `Fixture Album ${(index % 4_000) + 1}`,
        artistNames(random),
        duration,
        `spotify:track:${id}`,
        `https://open.spotify.com/track/${id}`,
        random() < 0.2 ? null : `https://i.scdn.co/image/${id}`,
        // The migration must never read this column; the rehearsal proves it
        // by keeping a payload whose artists would be obviously wrong.
        '{"artists":[{"name":"POISON — DO NOT READ"}],"marker":"raw_json"}',
        now,
      );
    }

    const insertUser = db.prepare(
      `INSERT INTO spotify_tracking_users
         (spotify_user_id, display_name, email, enabled, consented_at,
          disabled_at, created_at, updated_at, last_read_at)
       VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    );
    const insertToken = db.prepare(
      "INSERT INTO spotify_tokens (spotify_user_id, refresh_token, scope, updated_at) VALUES (?, ?, ?, ?)",
    );
    const insertSync = db.prepare(
      `INSERT INTO spotify_sync_state
         (spotify_user_id, last_played_at_ms, last_success_at, last_error, next_sync_after, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    const insertListen = db.prepare(
      `INSERT INTO spotify_listens
         (id, spotify_user_id, spotify_track_id, played_at, played_at_ms,
          context_type, context_uri, raw_json, created_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, ?)`,
    );

    let listenNumber = 0;

    counts.forEach((_listenCount, userIndex) => {
      const userId = `fixture-user-${String(userIndex + 1).padStart(3, "0")}`;
      // 311 of production's 452 accounts were enabled; the same ratio here.
      const enabled = userIndex < Math.round((options.users * 311) / 452) ? 1 : 0;
      const createdAt = now - Math.floor(random() * 500) * 86_400_000 - 86_400_000;
      const lastReadAt =
        random() < 0.1 ? 0 : now - Math.floor(random() * 200) * 86_400_000;
      const lastPlayedAtMs = now - Math.floor(random() * 30) * 86_400_000;

      insertUser.run(
        userId,
        pick(displayNames, random),
        `${userId}@fixture.test`,
        enabled,
        createdAt,
        createdAt,
        Math.max(createdAt, lastReadAt),
        lastReadAt,
      );
      insertToken.run(
        userId,
        `fixture-refresh-${userId}`,
        "user-read-recently-played user-top-read",
        now,
      );
      insertSync.run(
        userId,
        lastPlayedAtMs,
        enabled === 1 ? now : createdAt,
        null,
        0,
        now,
      );
    });

    counts.forEach((listenCount, userIndex) => {
      const userId = `fixture-user-${String(userIndex + 1).padStart(3, "0")}`;
      // Every play must be historical: the first is older than the whole span
      // plus the user's random lookback, so no listen lands in the future.
      const span = listenCount * 180_000 + 3_600_000;
      const base =
        now - span - Math.floor(random() * 300) * 86_400_000;
      let previousTimestamp = 0;

      for (let index = 0; index < listenCount; index += 1) {
        listenNumber += 1;

        // A repeat every 997 plays is the same millisecond as the row before
        // but a different track: the keyset's id tiebreak must keep both.
        const shareTimestamp = index > 0 && index % 997 === 0;
        const timestamp = shareTimestamp
          ? previousTimestamp
          : base + index * 180_000 + Math.floor(random() * 1_000);
        const trackIndex = Math.floor(random() * trackCount);
        const trackId = `fixture-track-${String(trackIndex + 1).padStart(6, "0")}`;

        previousTimestamp = timestamp;

        insertListen.run(
          `fixture-listen-${String(listenNumber).padStart(9, "0")}`,
          userId,
          trackId,
          new Date(timestamp).toISOString(),
          timestamp,
          now,
        );
      }
    });

    db.exec("COMMIT");

    const seconds = ((Date.now() - started) / 1_000).toFixed(1);

    console.log(
      `Wrote ${options.users} users, ${options.listens} listens and ${trackCount} tracks`,
    );
    console.log(`Big user: ${counts[0]} listens`);
    console.log(`Database: ${path}`);
    console.log(`Took ${seconds}s`);
  } catch (cause) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The failure may have happened before the transaction began.
    }

    throw cause;
  } finally {
    db.close();
  }
};

main();
