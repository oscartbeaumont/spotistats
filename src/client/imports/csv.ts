/**
 * A small streaming CSV reader.
 *
 * A 100 MB export must not become a 100 MB string, so the parser takes chunks
 * and emits one row at a time. It handles the parts that real exports use:
 * quoted fields, doubled quotes inside them, embedded newlines, CRLF and a
 * leading byte-order mark. A quote pair split across two chunks is kept, which
 * is the case a naive `split(",")` gets wrong.
 */
export class CsvParser {
  private field = "";
  private row: string[] = [];
  private inQuotes = false;
  /** The previous character closed a quoted section; a quote now escapes. */
  private afterQuote = false;
  /** A trailing CR was seen; the following LF must not add an empty row. */
  private sawCarriageReturn = false;
  /** A CR inside a quoted field; the LF of a CRLF is skipped. */
  private quotedCarriageReturn = false;

  push(chunk: string): string[][] {
    const rows: string[][] = [];
    const text = this.field === "" && this.row.length === 0
      ? chunk.replace(/^\uFEFF/, "")
      : chunk;

    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];

      if (character === undefined) continue;

      if (this.inQuotes) {
        if (this.quotedCarriageReturn) {
          this.quotedCarriageReturn = false;

          if (character === "\n") continue;
        }

        if (character === '"') {
          this.inQuotes = false;
          this.afterQuote = true;
        } else if (character === "\r") {
          this.field += "\n";
          this.quotedCarriageReturn = true;
        } else {
          this.field += character;
        }

        continue;
      }

      if (this.afterQuote) {
        this.afterQuote = false;

        if (character === '"') {
          this.field += '"';
          this.inQuotes = true;
          continue;
        }
      }

      if (character === '"' && this.field === "") {
        this.inQuotes = true;
        continue;
      }

      if (character === ",") {
        this.row.push(this.field);
        this.field = "";
        this.sawCarriageReturn = false;
        continue;
      }

      if (character === "\n") {
        if (this.sawCarriageReturn) {
          this.sawCarriageReturn = false;
          continue;
        }

        this.row.push(this.field);
        rows.push(this.row);
        this.row = [];
        this.field = "";
        continue;
      }

      if (character === "\r") {
        // CR ends the row; the LF that follows a CRLF is skipped by the
        // branch above so it cannot add an empty row.
        this.row.push(this.field);
        rows.push(this.row);
        this.row = [];
        this.field = "";
        this.sawCarriageReturn = true;
        continue;
      }

      this.field += character;
      this.sawCarriageReturn = false;
    }

    return rows;
  }

  /** Flushes the final row; a file need not end with a newline. */
  end(): string[][] {
    if (this.field === "" && this.row.length === 0) return [];

    this.row.push(this.field);
    const rows = [this.row];

    this.row = [];
    this.field = "";
    this.inQuotes = false;
    this.afterQuote = false;
    this.quotedCarriageReturn = false;

    return rows;
  }
}

/** Every row of a CSV document, including its header. */
export async function* csvRows(
  chunks: AsyncIterable<string>,
): AsyncGenerator<readonly string[]> {
  const parser = new CsvParser();

  for await (const chunk of chunks) {
    for (const row of parser.push(chunk)) {
      if (row.length === 1 && row[0] === "") continue;

      yield row;
    }
  }

  for (const row of parser.end()) {
    if (row.length === 1 && row[0] === "") continue;

    yield row;
  }
}

/** The header row of a sample, for detection and for the mapping step. */
export const firstRow = (text: string): readonly string[] | null => {
  const parser = new CsvParser();
  const rows = parser.push(text);

  if (rows.length > 0) return rows[0] ?? null;

  const tail = parser.end();

  return tail[0] ?? null;
};

/** Normalises a header cell so exports that change case still map. */
export const headerKey = (value: string): string =>
  value.trim().replace(/^\uFEFF/, "").toLowerCase();

/** Finds a column by one of several names, returning its index. */
export const columnIndex = (
  headers: readonly string[],
  ...names: readonly string[]
): number => {
  const wanted = new Set(names.map(headerKey));

  return headers.findIndex((header) => wanted.has(headerKey(header)));
};
