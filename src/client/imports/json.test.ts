import { describe, expect, it } from "vitest";

import { jsonArrayObjects, parseObject } from "./json";

const collect = async (text: readonly string[]): Promise<string[]> => {
  const objects: string[] = [];
  const chunks = (async function* () {
    yield* text;
  })();

  for await (const object of jsonArrayObjects(chunks)) objects.push(object);

  return objects;
};

describe("the streaming JSON array reader", () => {
  it("yields one raw object at a time across arbitrary chunks", async () => {
    const text = JSON.stringify([
      { title: "A } bracket", nested: { x: [1, 2] } },
      { title: 'Quote " here' },
    ]);
    const chunks = [...text];

    const objects = await collect(chunks);

    expect(objects).toHaveLength(2);
    expect(JSON.parse(objects[0] ?? "")).toMatchObject({
      title: "A } bracket",
      nested: { x: [1, 2] },
    });
    expect(JSON.parse(objects[1] ?? "")).toMatchObject({
      title: 'Quote " here',
    });
  });

  it("accepts an empty array", async () => {
    expect(await collect(["[]"])).toEqual([]);
    expect(await collect([" [ \n ] "])).toEqual([]);
  });

  it("rejects a document that is not an array", async () => {
    await expect(collect(['{"title":"one"}'])).rejects.toMatchObject({
      _tag: "UnsupportedFormat",
    });
  });

  it("rejects a file that ends mid-row", async () => {
    await expect(collect(['[{"title":"unfinished"'])).rejects.toMatchObject({
      _tag: "UnsupportedFormat",
    });
  });

  it("returns null for a row with broken JSON", () => {
    expect(parseObject("{not json}")).toBeNull();
    expect(parseObject("[]")).toBeNull();
    expect(parseObject('{"ok":true}')).toEqual({ ok: true });
  });
});
