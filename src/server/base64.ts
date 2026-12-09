/**
 * Base64 to bytes, on every runtime the app runs on.
 *
 * `Uint8Array.fromBase64` is recent enough that Node 24 in CI and some
 * Workers builds do not have it, while `atob` is in all of them. The helper
 * picks the native decoder when it exists and otherwise pays for the
 * character-code loop, so a suite that runs in both places sees the same
 * bytes.
 */

/** Decodes standard base64 (padding optional) to bytes. */
export const decodeBase64 = (value: string): Uint8Array<ArrayBuffer> => {
  if (typeof Uint8Array.fromBase64 === "function") {
    return Uint8Array.fromBase64(value);
  }

  const binary = atob(value);

  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
};
