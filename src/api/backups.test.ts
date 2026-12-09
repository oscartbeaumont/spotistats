import { describe, expect, it } from "vitest";

import { backupDownloadPath, parseBackupDownloadPath } from "./backups";

describe("parseBackupDownloadPath", () => {
  it("reads the job id from the download route", () => {
    expect(parseBackupDownloadPath("/api/backups/job-1/download")).toBe("job-1");
  });

  it("ignores everything that is not the download route", () => {
    for (const path of [
      "/api/backups",
      "/api/backups/job-1",
      "/api/backups/job-1/download/extra",
      "/api/uploads",
    ]) {
      expect(parseBackupDownloadPath(path), path).toBeNull();
    }
  });

  it("decodes a percent-encoded id", () => {
    expect(parseBackupDownloadPath("/api/backups/job%2F1/download")).toBe(
      "job/1",
    );
  });

  it("treats malformed percent-encoding as not this route", () => {
    // A truncated UTF-8 sequence and an unknown escape both throw inside
    // decodeURIComponent; neither may escape as a 500.
    for (const path of [
      "/api/backups/%E0%A4%A/download",
      "/api/backups/%ZZ/download",
    ]) {
      expect(parseBackupDownloadPath(path), path).toBeNull();
    }
  });

  it("round-trips the path helper", () => {
    expect(parseBackupDownloadPath(backupDownloadPath("job 1"))).toBe("job 1");
  });
});
