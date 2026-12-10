import { describe, expect, it } from "vitest";

import {
  averagePlayMinutes,
  checkCustomRange,
  customRangeDays,
  customRangeFromParams,
  customRangeMonth,
  defaultCustomRange,
  describeCustomRange,
  formatCustomRange,
  defaultOverviewRange,
  formatHours,
  hourWord,
  isoDayParam,
  overviewPresetRanges,
  overviewRangeFromParam,
  overviewSearchParams,
  peakHour,
  percentChange,
  periodPhrase,
  periodWord,
  previousPeriodLabel,
  shiftIsoDay,
  shiftIsoMonth,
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
    expect(periodWord("custom")).toBe("period");
  });

  it("uses a phrase that reads in a sentence", () => {
    expect(periodPhrase("30d")).toBe("this month");
    expect(periodPhrase("6m")).toBe("over six months");
    expect(periodPhrase("all")).toBe("in total");
    expect(periodPhrase("custom")).toBe("in this range");
  });
});

describe("overview URL state", () => {
  it("reads every range and falls back to the default month", () => {
    expect(overviewRangeFromParam("7d")).toBe("7d");
    expect(overviewRangeFromParam("30d")).toBe("30d");
    expect(overviewRangeFromParam("6m")).toBe("6m");
    expect(overviewRangeFromParam("1y")).toBe("1y");
    expect(overviewRangeFromParam("all")).toBe("all");
    expect(overviewRangeFromParam("custom")).toBe("custom");
    expect(overviewRangeFromParam(undefined)).toBe(defaultOverviewRange);
    expect(overviewRangeFromParam("nonsense")).toBe(defaultOverviewRange);
  });

  it("accepts only real ISO days", () => {
    expect(isoDayParam("2026-12-09")).toBe("2026-12-09");
    expect(isoDayParam("2026-02-31")).toBeUndefined();
    expect(isoDayParam("09/12/2026")).toBeUndefined();
    expect(isoDayParam(undefined)).toBeUndefined();
  });

  it("moves a day across month and year boundaries", () => {
    expect(shiftIsoDay("2026-12-09", -29)).toBe("2026-11-10");
    expect(shiftIsoDay("2026-01-01", -1)).toBe("2025-12-31");
    expect(shiftIsoDay("2026-02-28", 1)).toBe("2026-03-01");
  });

  it("resolves an incomplete or reversed custom range", () => {
    expect(customRangeFromParams(undefined, undefined, "2026-12-09")).toEqual({
      from: "2026-11-10",
      to: "2026-12-09",
    });
    expect(
      customRangeFromParams("2026-11-01", "2026-11-30", "2026-12-09"),
    ).toEqual({ from: "2026-11-01", to: "2026-11-30" });
    expect(
      customRangeFromParams("2026-11-30", "2026-11-01", "2026-12-09"),
    ).toEqual({ from: "2026-11-01", to: "2026-11-30" });
  });

  it("writes a clean URL, leaving the default range and week out", () => {
    expect(overviewSearchParams({ range: "30d" })).toEqual({
      range: undefined,
      from: undefined,
      to: undefined,
      week: undefined,
    });
    expect(overviewSearchParams({ range: "1y" })).toEqual({
      range: "1y",
      from: undefined,
      to: undefined,
      week: undefined,
    });
    expect(
      overviewSearchParams({
        range: "custom",
        from: "2026-11-01",
        to: "2026-11-30",
        week: "2026-11-24",
      }),
    ).toEqual({
      range: "custom",
      from: "2026-11-01",
      to: "2026-11-30",
      week: undefined,
    });
    expect(
      overviewSearchParams({ range: "7d", week: "2026-11-24" }),
    ).toEqual({
      range: "7d",
      from: undefined,
      to: undefined,
      week: "2026-11-24",
    });
  });
});

describe("custom range editor", () => {
  it("opens on the last 30 days ending today", () => {
    expect(defaultCustomRange("2026-12-10")).toEqual({
      from: "2026-11-11",
      to: "2026-12-10",
    });
    expect(customRangeDays("2026-11-11", "2026-12-10")).toBe(30);
    expect(customRangeDays("2026-12-10", "2026-12-10")).toBe(1);
    expect(customRangeDays("nope", "2026-12-10")).toBeNull();
  });

  it("opens the calendar with the range's end in view", () => {
    expect(customRangeMonth("2026-12-10", 2)).toBe("2026-11");
    expect(customRangeMonth("2026-12-10", 1)).toBe("2026-12");
    expect(customRangeMonth("2026-01-04", 2)).toBe("2025-12");
    expect(shiftIsoMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftIsoMonth("2026-01", -13)).toBe("2024-12");
  });

  it("keeps Custom out of the presets", () => {
    expect(overviewPresetRanges.map((option) => option.value)).toEqual([
      "7d",
      "30d",
      "6m",
      "1y",
      "all",
    ]);
  });

  it("accepts a complete, ordered range", () => {
    expect(
      checkCustomRange({ from: "2026-11-01", to: "2026-11-30" }, "2026-12-10"),
    ).toEqual({ ok: true, range: { from: "2026-11-01", to: "2026-11-30" } });
    expect(
      checkCustomRange({ from: "2026-12-10", to: "2026-12-10" }, "2026-12-10"),
    ).toEqual({ ok: true, range: { from: "2026-12-10", to: "2026-12-10" } });
  });

  it("explains an incomplete, reversed or future range", () => {
    const today = "2026-12-10";

    expect(checkCustomRange({ from: null, to: null }, today)).toEqual({
      ok: false,
      message: "Choose a start and an end date.",
    });
    expect(checkCustomRange({ from: null, to: "2026-11-30" }, today)).toEqual({
      ok: false,
      message: "Choose a start date.",
    });
    expect(checkCustomRange({ from: "2026-11-01", to: null }, today)).toEqual({
      ok: false,
      message: "Choose an end date.",
    });
    expect(
      checkCustomRange({ from: "2026-02-30", to: "2026-11-30" }, today),
    ).toEqual({ ok: false, message: "Choose a start date." });
    expect(
      checkCustomRange({ from: "2026-11-30", to: "2026-11-01" }, today),
    ).toEqual({ ok: false, message: "The end date is before the start date." });
    expect(
      checkCustomRange({ from: "2026-12-11", to: "2026-12-20" }, today),
    ).toEqual({ ok: false, message: "The start date is in the future." });
  });

  it("labels a range briefly, adding the year only when it is needed", () => {
    const today = "2026-12-10";

    expect(
      formatCustomRange({ from: "2026-11-12", to: "2026-12-09" }, today, "en-GB"),
    ).toBe("12 Nov – 9 Dec");
    expect(
      formatCustomRange({ from: "2026-11-12", to: "2026-11-12" }, today, "en-GB"),
    ).toBe("12 Nov");
    expect(
      formatCustomRange({ from: "2025-03-01", to: "2025-04-09" }, today, "en-GB"),
    ).toBe("1 Mar – 9 Apr 2025");
    expect(
      formatCustomRange({ from: "2025-12-20", to: "2026-01-04" }, today, "en-GB"),
    ).toBe("20 Dec 2025 – 4 Jan 2026");
  });

  it("writes the range out in full for screen readers", () => {
    expect(
      describeCustomRange({ from: "2026-11-12", to: "2026-12-09" }, "en-GB"),
    ).toBe("12 November 2026 to 9 December 2026");
    expect(
      describeCustomRange({ from: "2026-11-12", to: "2026-11-12" }, "en-GB"),
    ).toBe("12 November 2026");
  });

  it("round-trips an applied range through the URL", () => {
    const today = "2026-12-10";
    const applied = checkCustomRange(
      { from: "2026-10-01", to: "2026-10-31" },
      today,
    );

    if (!applied.ok) throw new Error(applied.message);

    const params = overviewSearchParams({ range: "custom", ...applied.range });

    expect(params).toEqual({
      range: "custom",
      from: "2026-10-01",
      to: "2026-10-31",
      week: undefined,
    });
    expect(overviewRangeFromParam(params.range)).toBe("custom");
    expect(customRangeFromParams(params.from, params.to, today)).toEqual(
      applied.range,
    );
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
