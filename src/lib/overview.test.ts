import { describe, expect, it } from "vitest";

import {
  averagePlayMinutes,
  formatHours,
  hourWord,
  peakHour,
  percentChange,
  periodPhrase,
  periodWord,
  previousPeriodLabel,
  streakSeries,
  streakStart,
  topArtistName,
} from "./overview";

const hour = 3_600_000;

describe("overview periods", () => {
  it("names every range the control offers", () => {
    expect(periodWord("7d")).toBe("week");
    expect(periodWord("30d")).toBe("month");
    expect(periodWord("6m")).toBe("six months");
    expect(periodWord("1y")).toBe("year");
    expect(periodWord("all")).toBe("all time");
  });

  it("uses a phrase that reads in a sentence", () => {
    expect(periodPhrase("30d")).toBe("this month");
    expect(periodPhrase("6m")).toBe("over six months");
    expect(periodPhrase("all")).toBe("in total");
  });
});

describe("formatHours", () => {
  it("keeps one decimal for ordinary totals", () => {
    expect(formatHours(83.9 * hour)).toBe("83.9");
  });

  it("rounds once the number is long enough to lose the decimal", () => {
    expect(formatHours(1_234.4 * hour)).toBe("1,234");
  });
});

describe("percentChange", () => {
  it("compares against a non-empty previous period", () => {
    expect(percentChange(110, 100)).toBeCloseTo(10);
    expect(percentChange(90, 100)).toBeCloseTo(-10);
  });

  it("has no answer for a first period or an all-time read", () => {
    expect(percentChange(10, 0)).toBeNull();
    expect(percentChange(10, null)).toBeNull();
    expect(percentChange(10, undefined)).toBeNull();
  });
});

describe("averagePlayMinutes", () => {
  it("divides listening time by plays, not by distinct tracks", () => {
    expect(averagePlayMinutes(83.9 * hour, 1_734)).toBe(3);
  });

  it("has no answer without plays or duration", () => {
    expect(averagePlayMinutes(0, 10)).toBeNull();
    expect(averagePlayMinutes(10 * hour, 0)).toBeNull();
  });
});

describe("peakHour", () => {
  it("finds the busiest hour", () => {
    const hours = Array.from({ length: 24 }, () => 0);
    hours[13] = 40;
    hours[19] = 12;

    expect(peakHour(hours)).toBe(13);
  });

  it("has no peak when nothing played", () => {
    expect(peakHour(Array.from({ length: 24 }, () => 0))).toBeNull();
  });
});

describe("hourWord", () => {
  it("reads as a time inside a sentence", () => {
    expect(hourWord(12)).toBe("noon");
    expect(hourWord(0)).toBe("midnight");
    expect(hourWord(13)).toBe("1pm");
    expect(hourWord(23)).toBe("11pm");
    expect(hourWord(-1)).toBe("11pm");
  });
});

describe("streakStart", () => {
  it("finds where the trailing run of listening days begins", () => {
    const trend = [0, 2, 0, 1, 1, 3].map((listens) => ({ listens }));

    expect(streakStart(trend, "day")).toBe(3);
  });

  it("is null when the last day has no plays or the unit is months", () => {
    expect(streakStart([{ listens: 1 }, { listens: 0 }], "day")).toBeNull();
    expect(streakStart([{ listens: 1 }, { listens: 1 }], "month")).toBeNull();
  });
});

describe("streakSeries", () => {
  it("counts the run of listening days ending at each day", () => {
    expect(
      streakSeries(
        [0, 1, 1, 0, 1, 1, 1].map((listens) => ({ listens })),
        "day",
      ),
    ).toEqual([0, 1, 2, 0, 1, 2, 3]);
  });

  it("has no daily shape for monthly buckets", () => {
    expect(streakSeries([{ listens: 1 }], "month")).toEqual([]);
  });
});

describe("topArtistName", () => {
  it("takes the first name or reports none", () => {
    expect(topArtistName([{ name: "Low Season" }])).toBe("Low Season");
    expect(topArtistName([])).toBeNull();
  });
});

describe("previousPeriodLabel", () => {
  it("counts the comparison days inclusively", () => {
    const day = 86_400_000;

    expect(previousPeriodLabel({ fromMs: 0, toMs: 29.8 * day })).toBe(
      "compared with the previous 30 days",
    );
  });

  it("is absent for all time", () => {
    expect(previousPeriodLabel(undefined)).toBeNull();
  });
});
