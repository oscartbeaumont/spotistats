import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { latestVersion, migrate, migrations } from "./schema";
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
  it("starts at v1 with the ARCHITECTURE §4 tables", () => {
    expect(latestVersion).toBe(1);
    expect(tables()).toEqual(
      expect.arrayContaining([
        "meta",
        "tracks",
        "track_sources",
        "track_artists",
        "plays",
      ]),
    );
  });

  it("records the applied version", () => {
    expect(
      store.database
        .prepare("select value from meta where key = 'schema_version'")
        .get(),
    ).toEqual({ value: "1" });
  });

  it("is idempotent", () => {
    expect(migrate(store.sql)).toBe(1);
    expect(migrate(store.sql)).toBe(1);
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
