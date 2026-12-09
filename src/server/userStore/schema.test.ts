import { DatabaseSync } from "node:sqlite";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { latestVersion, migrate, migrations } from "./schema";
import { SqliteSql } from "./sql";
import { openStore, type TestStore } from "./testSql";

let store: TestStore;

beforeEach(() => {
  store = openStore();
});

afterEach(() => store.close());

const tables = (): readonly string[] =>
  store.database
    .prepare("select name from sqlite_master where type = 'table' order by name")
    .all()
    .map((row) => String((row as { name: unknown }).name));

describe("UserStore schema", () => {
  it("starts at v2 with the ARCHITECTURE §4 tables and artist refs", () => {
    expect(latestVersion).toBe(2);
    expect(tables()).toEqual(
      expect.arrayContaining([
        "meta",
        "tracks",
        "track_sources",
        "track_artists",
        "plays",
        "artist_sources",
      ]),
    );
  });

  it("records the applied version", () => {
    expect(
      store.database
        .prepare("select value from meta where key = 'schema_version'")
        .get(),
    ).toEqual({ value: "2" });
  });

  it("is idempotent", () => {
    expect(migrate(store.sql)).toBe(2);
    expect(migrate(store.sql)).toBe(2);
  });

  it("migrates an existing v1 store in place", () => {
    const database = new DatabaseSync(":memory:");
    const sql = new SqliteSql(database);
    const v1 = migrations[0];

    sql.exec(
      "create table if not exists meta (key text primary key, value text not null)",
    );

    for (const statement of v1?.statements ?? []) sql.exec(statement);

    sql.exec("insert into meta (key, value) values ('schema_version', '1')");
    sql.exec(
      "insert into tracks (norm_key, title, artists) values ('key', 'Midnight City', '[\"M83\"]')",
    );

    expect(migrate(sql)).toBe(2);
    expect(
      database.prepare("select count(*) as count from tracks").get(),
    ).toEqual({ count: 1 });
    expect(
      database
        .prepare(
          "select count(*) as count from sqlite_master where type = 'table' and name = 'artist_sources'",
        )
        .get(),
    ).toEqual({ count: 1 });

    database.close();
  });

  it("pins the play indexes that keep dedupe and stats fast", () => {
    const indexes = store.database
      .prepare("select name from sqlite_master where type = 'index' order by name")
      .all()
      .map((row) => String((row as { name: unknown }).name));

    expect(indexes).toEqual(
      expect.arrayContaining([
        "idx_plays_time",
        "idx_plays_track",
        "idx_plays_duplicate",
        "idx_artist_sources_name",
      ]),
    );
  });
});

describe("migration list", () => {
  it("orders versions without gaps from 1", () => {
    expect(migrations.map((migration) => migration.version)).toEqual(
      migrations.map((_migration, index) => index + 1),
    );
  });
});
