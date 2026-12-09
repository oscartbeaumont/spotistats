import { describe, expect, it } from "vitest";

import {
  announcementToShow,
  readAnnouncementBody,
} from "./announcement";

describe("readAnnouncementBody", () => {
  it("reads the published text", () => {
    expect(readAnnouncementBody({ announcement: "Rebuild on Tuesday." })).toBe(
      "Rebuild on Tuesday.",
    );
    expect(readAnnouncementBody({ announcement: "" })).toBe("");
  });

  it("refuses a body it does not recognise", () => {
    for (const body of [null, undefined, {}, { announcement: 3 }, "Rebuild"]) {
      expect(readAnnouncementBody(body), JSON.stringify(body)).toBeNull();
    }
  });
});

describe("announcementToShow", () => {
  it("hides itself when the var is empty", () => {
    expect(announcementToShow("", null)).toBe("");
    expect(announcementToShow("   ", null)).toBe("");
    expect(announcementToShow(null, null)).toBe("");
    expect(announcementToShow(undefined, null)).toBe("");
  });

  it("shows the published text, trimmed", () => {
    expect(announcementToShow("  Rebuild on Tuesday.  ", null)).toBe(
      "Rebuild on Tuesday.",
    );
  });

  it("stays hidden once this browser dismissed that text", () => {
    expect(announcementToShow("Rebuild on Tuesday.", "Rebuild on Tuesday.")).toBe(
      "",
    );
  });

  it("shows again when the announcement changes", () => {
    expect(
      announcementToShow("Rebuild on Wednesday.", "Rebuild on Tuesday."),
    ).toBe("Rebuild on Wednesday.");
  });
});