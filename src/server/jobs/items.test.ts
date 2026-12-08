import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { NewJobItem } from "./items";
import {
  migrateJobItems,
  putItems,
  readItemByKey,
  readItems,
} from "./items";
import { SqliteSql } from "../userStore/sql";

let database: DatabaseSync;
let sql: SqliteSql;

beforeEach(() => {
  database = new DatabaseSync(":memory:");
  sql = new SqliteSql(database);
  migrateJobItems(sql);
});

afterEach(() => database.close());

const item = (
  itemKey: string,
  status: NewJobItem["status"] = "matched",
): NewJobItem => ({
  itemKey,
  status,
  source: { title: itemKey },
  chosen: { title: itemKey },
  candidates: [{ title: itemKey }, { title: `${itemKey} (remix)` }],
});

describe("job items", () => {
  it("assigns row ids and keeps the JSON payloads", () => {
    putItems(sql, [item("one"), item("two", "review")]);

    const page = readItems(sql, { status: null, cursor: null, limit: 10 });

    expect(page.items.map((row) => row.id)).toEqual([1, 2]);
    expect(page.items[1]).toEqual({
      id: 2,
      itemKey: "two",
      status: "review",
      source: { title: "two" },
      chosen: { title: "two" },
      candidates: [
        { title: "two" },
        { title: "two (remix)" },
      ],
    });
    expect(page.total).toBe(2);
    expect(page.nextCursor).toBeNull();
  });

  it("upserts by itemKey so a retried step keeps the row and its id", () => {
    putItems(sql, [item("one", "review")]);
    const first = readItemByKey(sql, "one");
    putItems(sql, [{ ...item("one", "written"), chosen: { title: "chosen" } }]);
    const second = readItemByKey(sql, "one");

    expect(first?.id).toBe(1);
    expect(second).toEqual({
      id: 1,
      itemKey: "one",
      status: "written",
      source: { title: "one" },
      chosen: { title: "chosen" },
      candidates: [
        { title: "one" },
        { title: "one (remix)" },
      ],
    });
    expect(readItems(sql, { status: null, cursor: null, limit: 10 }).total).toBe(1);
  });

  it("filters by status and pages with the row id as the cursor", () => {
    putItems(sql, [
      item("a", "review"),
      item("b", "matched"),
      item("c", "review"),
      item("d", "review"),
    ]);

    const first = readItems(sql, { status: "review", cursor: null, limit: 2 });
    const second = readItems(sql, {
      status: "review",
      cursor: first.nextCursor,
      limit: 2,
    });
    const beyond = readItems(sql, {
      status: "review",
      cursor: 4,
      limit: 2,
    });

    expect(first.items.map((row) => row.itemKey)).toEqual(["a", "c"]);
    expect(first.total).toBe(3);
    expect(first.nextCursor).toBe(3);
    expect(second.items.map((row) => row.itemKey)).toEqual(["d"]);
    expect(second.nextCursor).toBeNull();
    expect(beyond.items).toEqual([]);
    expect(beyond.total).toBe(3);
  });

  it("clamps a huge page and starts after the cursor", () => {
    putItems(sql, [item("a"), item("b"), item("c")]);

    const page = readItems(sql, { status: null, cursor: 2, limit: 10_000 });

    expect(page.items.map((row) => row.itemKey)).toEqual(["c"]);
    expect(page.nextCursor).toBeNull();
  });
});
