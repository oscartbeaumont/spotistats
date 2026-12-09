import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { apiSignature, signedParams } from "./signature";

/**
 * Last.fm's signature is only correct when the parameter order, the excluded
 * `format` and the hex encoding all match, so the expected value is computed
 * with Node's own MD5 from the documented string rather than copied from our
 * implementation.
 */
const md5 = (value: string): string =>
  createHash("md5").update(value).digest("hex");

describe("the Last.fm signature", () => {
  it("hashes the parameters in name order with the secret appended", () => {
    const signature = apiSignature(
      {
        method: "auth.getSession",
        api_key: "app-key",
        token: "0123456789abcdef",
      },
      "shared-secret",
    );

    expect(signature).toBe(
      md5(
        "api_keyapp-keymethodauth.getSessiontoken0123456789abcdefshared-secret",
      ),
    );
  });

  it("leaves format out of the signed string", () => {
    const withFormat = apiSignature(
      { method: "user.getInfo", api_key: "key", format: "json" },
      "secret",
    );
    const withoutFormat = apiSignature(
      { method: "user.getInfo", api_key: "key" },
      "secret",
    );

    expect(withFormat).toBe(withoutFormat);
  });

  it("produces lowercase RFC 1321 hex", () => {
    // The standard MD5 test vector for "abc".
    expect(apiSignature({}, "abc")).toBe(
      "900150983cd24fb0d6963f7d28e17f72",
    );
  });

  it("keeps the original parameters when signing a call", () => {
    const signed = signedParams(
      { method: "track.love", artist: "M83", track: "Midnight City" },
      "secret",
    );

    expect(signed).toMatchObject({
      method: "track.love",
      artist: "M83",
      track: "Midnight City",
    });
    expect(signed.api_sig).toMatch(/^[0-9a-f]{32}$/);
  });
});
