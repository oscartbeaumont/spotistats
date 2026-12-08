import { md5 } from "@noble/hashes/legacy.js";

/**
 * Last.fm's request signature (ARCHITECTURE §6, T14).
 *
 * Every signed call concatenates each parameter's name and value in
 * alphabetical order, appends the application's shared secret, and MD5s the
 * result as lowercase hex. The API needs MD5, which WebCrypto does not offer,
 * so the digest comes from a small audited implementation.
 *
 * `format` and `callback` are excluded: they choose how the response is
 * serialised, not what was asked for, and Last.fm does not include them.
 */

const utf8 = new TextEncoder();

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** Parameters that never take part in the signature. */
const unsigned = new Set(["format", "callback"]);

/**
 * The signature of one call.
 *
 * The caller passes exactly the parameters it will send, including
 * `method`, `api_key` and `sk` where they apply; adding `api_sig` happens
 * afterwards and is never part of its own input.
 */
export const apiSignature = (
  params: Readonly<Record<string, string>>,
  sharedSecret: string,
): string => {
  const payload = Object.entries(params)
    .filter(([name]) => !unsigned.has(name))
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([name, value]) => `${name}${value}`)
    .join("");

  return hex(md5(utf8.encode(payload + sharedSecret)));
};

/** The call's parameters plus its `api_sig`, ready to send. */
export const signedParams = (
  params: Readonly<Record<string, string>>,
  sharedSecret: string,
) => ({
  ...params,
  api_sig: apiSignature(params, sharedSecret),
});
