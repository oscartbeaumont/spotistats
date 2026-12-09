import { describe, expect, it, vi } from "vitest";

import { decodeBase64 } from "./base64";

const bytesOf = (value: string) => Array.from(value, (character) => character.charCodeAt(0));

/**
 * Runs `body` with the native decoder removed, the way Node 24 in CI and
 * older Workers builds lack it. Restores the property even if the body throws.
 */
const withoutNativeDecoder = <A>(body: () => A): A => {
  const descriptor = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");

  Object.defineProperty(Uint8Array, "fromBase64", {
    configurable: true,
    writable: true,
    value: undefined,
  });

  try {
    return body();
  } finally {
    if (descriptor === undefined) {
      Reflect.deleteProperty(Uint8Array, "fromBase64");
    } else {
      Object.defineProperty(Uint8Array, "fromBase64", descriptor);
    }
  }
};

describe("decodeBase64", () => {
  it("decodes standard base64 with padding", () => {
    expect(bytesOf("hello")).toEqual([104, 101, 108, 108, 111]);
    expect([...decodeBase64("aGVsbG8=")]).toEqual(bytesOf("hello"));
  });

  it("accepts unpadded input", () => {
    expect([...decodeBase64("aGVsbG8")]).toEqual(bytesOf("hello"));
  });

  it("decodes every byte value", () => {
    // 00 7F 80 FF: a decoder that treats the binary string as UTF-8 loses
    // the top bit here, which is the bug the helper exists to avoid.
    expect([...decodeBase64("AH+A/w==")]).toEqual([0, 127, 128, 255]);
  });

  it("decodes the empty string to no bytes", () => {
    expect(decodeBase64("")).toHaveLength(0);
  });

  it("rejects input that is not base64", () => {
    expect(() => decodeBase64("not base64!")).toThrow();
  });

  it("falls back to atob when the native decoder is missing", () => {
    const atobSpy = vi.spyOn(globalThis, "atob");

    try {
      const bytes = withoutNativeDecoder(() => decodeBase64("AH+A/w=="));

      expect([...bytes]).toEqual([0, 127, 128, 255]);
      expect(atobSpy).toHaveBeenCalled();
    } finally {
      atobSpy.mockRestore();
    }
  });
});
