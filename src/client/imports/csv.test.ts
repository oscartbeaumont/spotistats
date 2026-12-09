import { describe, expect, it } from "vitest";

import { columnIndex, CsvParser, csvRows, firstRow } from "./csv";

const collect = async (text: readonly string[]): Promise<readonly string[][]> => {
  const rows: string[][] = [];
  const chunks = (async function* () {
    yield* text;
  })();

  for await (const row of csvRows(chunks)) rows.push([...row]);

  return rows;
};

describe("the streaming CSV parser", () => {
  it("reads quoted commas, escaped quotes and CRLF", async () => {
    const rows = await collect([
      'title,artist\r\n"Song, with comma",The "Best" Artist\r\n"She said ""hello""",Someone\r\n',
    ]);

    expect(rows).toEqual([
      ["title", "artist"],
      ["Song, with comma", 'The "Best" Artist'],
      ['She said "hello"', "Someone"],
    ]);
  });

  it("keeps a newline inside a quoted field", async () => {
    const rows = await collect(['title,artist\n"Two\nLines",Artist\n']);

    const newline = String.fromCharCode(10);
    expect(rows[1]).toEqual([`Two${newline}Lines`, "Artist"]);
  });

  it("turns a CRLF inside a quoted field into one newline", async () => {
    const newline = String.fromCharCode(10);
    const crlf = String.fromCharCode(13, 10);
    const rows = await collect([
      `title,artist${crlf}"Two${crlf}Lines",Artist${crlf}`,
    ]);

    expect(rows[1]).toEqual([`Two${newline}Lines`, "Artist"]);
  });

  it("keeps a doubled quote split across chunks", async () => {
    const parser = new CsvParser();
    const rows = [
      ...parser.push('title\n"say ""'),
      ...parser.push('hi"""\n'),
      ...parser.end(),
    ];

    expect(rows).toEqual([["title"], ['say "hi"']]);
  });

  it("strips a byte-order mark and skips blank lines", async () => {
    const rows = await collect([
      "\uFEFFtitle,artist\n\nSong,Artist\n",
    ]);

    expect(rows).toEqual([
      ["title", "artist"],
      ["Song", "Artist"],
    ]);
  });

  it("flushes a final row with no newline", async () => {
    const rows = await collect(["title,artist\nSong,Artist"]);

    expect(rows[1]).toEqual(["Song", "Artist"]);
  });

  it("maps headers case-insensitively", () => {
    expect(columnIndex(["Event Type", "Song Name"], "event type")).toBe(0);
    expect(columnIndex(["Event Type", "Song Name"], "Song Artist", "Song Name")).toBe(1);
    expect(columnIndex(["A"], "B")).toBe(-1);
  });

  it("reads the first row for detection", () => {
    expect(firstRow('Title,Artist\n"Song",Someone')).toEqual([
      "Title",
      "Artist",
    ]);
  });
});
