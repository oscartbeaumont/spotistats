import { describe, expect, it } from "vitest";

import {
  normalizeUsername,
  usernameMaxLength,
  validateUsername,
} from "./usernames";

describe("normalizeUsername", () => {
  it("trims and lowercases", () => {
    expect(normalizeUsername("  Melody.99 ")).toBe("melody.99");
  });
});

describe("validateUsername", () => {
  it("accepts a name in the documented grammar", () => {
    expect(validateUsername("melody")).toBe("ok");
    expect(validateUsername("melody_99")).toBe("ok");
    expect(validateUsername("a.b.c")).toBe("ok");
  });

  it("accepts names at both length bounds", () => {
    expect(validateUsername("abc")).toBe("ok");
    expect(
      validateUsername("abcdefghijklmnopqrst".slice(0, usernameMaxLength)),
    ).toBe("ok");
  });

  it("reports length below 3 and above 20", () => {
    expect(validateUsername("ab")).toEqual({ reason: "length" });
    expect(validateUsername("a".repeat(usernameMaxLength + 1))).toEqual({
      reason: "length",
    });
  });

  it("reports characters outside a-z 0-9 _ .", () => {
    expect(validateUsername("mélodie")).toEqual({ reason: "characters" });
    expect(validateUsername("melody!")).toEqual({ reason: "characters" });
    expect(validateUsername("melody x")).toEqual({ reason: "characters" });
    expect(validateUsername("-melody-")).toEqual({ reason: "characters" });
  });

  it("reports separators at the ends and in runs", () => {
    expect(validateUsername(".melody")).toEqual({ reason: "pattern" });
    expect(validateUsername("melody.")).toEqual({ reason: "pattern" });
    expect(validateUsername("melody..99")).toEqual({ reason: "pattern" });
    expect(validateUsername("melody__99")).toEqual({ reason: "pattern" });
    expect(validateUsername("melody._99")).toEqual({ reason: "pattern" });
  });

  it("reports reserved names, whatever the case", () => {
    expect(validateUsername("oscar")).toEqual({ reason: "reserved" });
    expect(validateUsername("OSCAR")).toEqual({ reason: "reserved" });
    expect(validateUsername("Story")).toEqual({ reason: "reserved" });
    expect(validateUsername("everyplay")).toEqual({ reason: "reserved" });
    expect(validateUsername("spotistats")).toEqual({ reason: "reserved" });
  });

  it("reports names impersonating staff or a service", () => {
    expect(validateUsername("spotifyfan")).toEqual({ reason: "impersonation" });
    expect(validateUsername("officialmelody")).toEqual({
      reason: "impersonation",
    });
    expect(validateUsername("melody_admin")).toEqual({
      reason: "impersonation",
    });
    expect(validateUsername("helpdesk_oscar")).toEqual({
      reason: "impersonation",
    });
    expect(validateUsername("applemusic_news")).toEqual({
      reason: "impersonation",
    });
  });


  it("reports impersonation hidden behind separators", () => {
    // Separators are legal, so the reserved and impersonation rules read the
    // name with them removed too: otherwise `adm.in` reads as "admin".
    expect(validateUsername("adm.in")).toEqual({ reason: "reserved" });
    expect(validateUsername("spot.ify")).toEqual({ reason: "reserved" });
    expect(validateUsername("offi.cial")).toEqual({ reason: "reserved" });
    expect(validateUsername("admin.oscar")).toEqual({ reason: "impersonation" });
    expect(validateUsername("spot.ify_news")).toEqual({
      reason: "impersonation",
    });
    expect(validateUsername("ver.ify")).toEqual({ reason: "impersonation" });
    expect(validateUsername("veri.fy")).toEqual({ reason: "impersonation" });
  });
  it("reports profanity, including leetspeak and separator evasion", () => {
    expect(validateUsername("shit")).toEqual({ reason: "profanity" });
    expect(validateUsername("sh1t")).toEqual({ reason: "profanity" });
    expect(validateUsername("f.u.c.k")).toEqual({ reason: "profanity" });
    expect(validateUsername("s_h_i_t")).toEqual({ reason: "profanity" });
  });

  it("does not report innocent words the filter could catch", () => {
    for (const name of ["classic", "assassin", "analysis", "grape", "bass"]) {
      expect(validateUsername(name)).toBe("ok");
    }
  });
});
