import { describe, expect, it } from "vitest";

import type { JobRecord, JobStatus } from "~/api/jobs";

import { activeJobs, finishedUnseen } from "./unseen";

const job = (id: string, status: JobStatus, resultSeen = false): JobRecord => ({
  id,
  kind: "transfer",
  status,
  params: null,
  progress: null,
  result: null,
  error: null,
  resultSeen,
  createdAt: 0,
  updatedAt: 0,
  finishedAt: status === "succeeded" ? 0 : null,
});

describe("unseen finished jobs", () => {
  it("keeps only finished jobs whose result was never opened", () => {
    expect(
      finishedUnseen([
        job("a", "succeeded"),
        job("b", "succeeded", true),
        job("c", "running"),
        job("d", "failed"),
        job("e", "cancelled", true),
      ]).map((value) => value.id),
    ).toEqual(["a", "d"]);
  });

  it("treats a job holding a slot as active", () => {
    const statuses: JobStatus[] = [
      "queued",
      "running",
      "needs_review",
      "writing",
      "waiting_quota",
      "succeeded",
      "failed",
      "cancelled",
    ];

    expect(
      activeJobs(statuses.map((status, index) => job(String(index), status))).map(
        (value) => value.status,
      ),
    ).toEqual(["queued", "running", "needs_review", "writing", "waiting_quota"]);
  });
});
