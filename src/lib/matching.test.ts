import { describe, expect, it } from "vitest";

import {
  bucket,
  durationCloseness,
  isrcMatches,
  type MatchBucket,
  type MatchCandidate,
  type MatchSubject,
  normalise,
  normaliseIsrc,
  parseYoutubeTitle,
  rankCandidates,
  score,
  similarity,
  versionFlags,
} from "./matching";

describe("normalise", () => {
  it("folds case, accents and punctuation", () => {
    expect(normalise("  Beyoncé — Halo! ")).toBe("beyonce halo");
  });

  it("keeps non-Latin scripts", () => {
    expect(normalise("夜に駆ける")).toBe("夜に駆ける");
    expect(normalise("Кино")).toBe("кино");
    // NFKD decomposes Hangul into jamo, which is still the same title: both
    // sides of a comparison go through the same fold.
    expect(normalise("방탄소년단")).not.toBe("");
    expect(similarity("방탄소년단", "방탄소년단")).toBe(1);
  });

  it("expands ampersands", () => {
    expect(normalise("Simon & Garfunkel")).toBe("simon and garfunkel");
  });

  it("joins apostrophes instead of splitting the word", () => {
    expect(normalise("Don't Stop Me Now")).toBe("dont stop me now");
    expect(normalise("Don’t Stop Me Now")).toBe("dont stop me now");
  });

  it("drops featuring credits", () => {
    expect(normalise("Song (feat. Someone)")).toBe("song");
    expect(normalise("Song - ft. Someone")).toBe("song");
    expect(normalise("M83 feat. Someone")).toBe("m83");
  });

  it("drops version labels", () => {
    expect(normalise("Song - 2011 Remaster")).toBe("song");
    expect(normalise("Song (Remastered)")).toBe("song");
    expect(normalise("Song (Radio Edit)")).toBe("song");
    expect(normalise("Song (Live)")).toBe("song");
    expect(normalise("Song (Sped Up)")).toBe("song");
    expect(normalise("Song - Live at Wembley")).toBe("song");
  });

  it("keeps parentheticals that are part of the title", () => {
    expect(normalise("Song (I Live for You)")).toBe("song i live for you");
    expect(normalise("Live Forever")).toBe("live forever");
  });

  it("keeps words that only look like credits", () => {
    expect(normalise("Dance with Me")).toBe("dance with me");
  });

  it("leaves upload markers for the YouTube parser", () => {
    expect(normalise("Song (Official Audio)")).toBe("song official audio");
  });
});

describe("versionFlags", () => {
  const cases: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["Song", []],
    ["Song (feat. X)", []],
    ["Song (Remastered)", ["remaster"]],
    ["Song - 2011 Remaster", ["remaster"]],
    ["Song (Radio Edit)", ["edit"]],
    ["Song (Live)", ["live"]],
    ["Song - Live at Wembley", ["live"]],
    ["Song (Remix)", ["remix"]],
    ["Song (Acoustic)", ["acoustic"]],
    ["Song (Instrumental)", ["instrumental"]],
    ["Song (Karaoke Version)", ["karaoke"]],
    ["Song (Cover)", ["cover"]],
    ["Song (Sped Up)", ["sped up"]],
    ["Song (Slowed + Reverb)", ["slowed"]],
    ["Song (Demo)", ["demo"]],
    ["Song (Live) [Remix]", ["live", "remix"]],
    ["Song (I Live for You)", []],
    ["Live Forever", []],
    ["Song (Album Version)", []],
  ];

  for (const [title, expected] of cases) {
    it(`reads ${JSON.stringify(title)} as ${expected.length === 0 ? "no flags" : expected.join(", ")}`, () => {
      expect([...versionFlags(title)].sort()).toEqual([...expected].sort());
    });
  }
});

describe("similarity", () => {
  it("is one for equal names after normalising", () => {
    expect(similarity("Song (feat. X)", "Song")).toBe(1);
    expect(similarity("Beyoncé", "BEYONCE")).toBe(1);
  });

  it("is zero when either name is empty", () => {
    expect(similarity("", "Song")).toBe(0);
  });

  it("scores a one-word typo as nearly equal", () => {
    expect(similarity("Midnight City", "Midnight Citty")).toBeGreaterThan(0.95);
  });

  it("pools tokens so word order and articles cost little", () => {
    expect(similarity("The Less I Know the Better", "Less I Know Better")).toBeGreaterThan(0.85);
    expect(similarity("Midnight City", "City Midnight")).toBe(1);
  });

  it("scores unrelated names low", () => {
    expect(similarity("Midnight City", "Bohemian Rhapsody")).toBeLessThan(0.6);
  });

  it("compares Japanese and Cyrillic titles without emptying them", () => {
    expect(similarity("夜に駆ける", "夜に駆ける")).toBe(1);
    expect(similarity("夜に駆ける", "群青")).toBeLessThan(0.5);
    expect(similarity("Кино", "Кино")).toBe(1);
  });
});

const album = "Neon Harbour";
const duration = 210_000;

const song = (
  title: string,
  artists: readonly string[],
  options: {
    readonly album?: string | null;
    readonly durationMs?: number | null;
    readonly isrc?: string | null;
  } = {},
): MatchSubject => ({
  title,
  artists,
  album: options.album === undefined ? album : options.album,
  durationMs: options.durationMs === undefined ? duration : options.durationMs,
  isrc: options.isrc ?? null,
});

const candidate = (
  title: string,
  artists: readonly string[],
  options: {
    readonly album?: string | null;
    readonly durationMs?: number | null;
    readonly isrc?: string | null;
    readonly service?: MatchCandidate["service"];
    readonly channel?: string | null;
    readonly popularity?: number | null;
  } = {},
): MatchCandidate => ({
  ...song(title, artists, options),
  service: options.service,
  channel: options.channel,
  popularity: options.popularity,
});

interface Case {
  readonly name: string;
  readonly source: MatchSubject;
  readonly candidate: MatchCandidate;
  readonly bucket: MatchBucket;
}

/**
 * The matching table.
 *
 * Every case is a shape the five services actually produce: the same recording
 * with different packaging, the same words for a different recording, or an
 * unrelated result. The bucket is the decision the transfer makes from it:
 * confident copies silently, review asks, missing offers the candidates for a
 * manual choice.
 */
const cases: readonly Case[] = [
  // Same recording, different packaging.
  {
    name: "identical metadata",
    source: song("Midnight City", ["M83"]),
    candidate: candidate("Midnight City", ["M83"]),
    bucket: "confident",
  },
  {
    name: "case and spacing",
    source: song("MIDNIGHT  CITY", ["m83"]),
    candidate: candidate("midnight city", ["M83"]),
    bucket: "confident",
  },
  {
    name: "punctuation and apostrophes",
    source: song("Don't Stop Me Now", ["Queen"]),
    candidate: candidate("Dont Stop Me Now", ["Queen"]),
    bucket: "confident",
  },
  {
    name: "accents folded",
    source: song("Déjà Vu", ["Beyoncé"]),
    candidate: candidate("Deja Vu", ["Beyonce"]),
    bucket: "confident",
  },
  {
    name: "ampersand versus and",
    source: song("The Boxer", ["Simon & Garfunkel"]),
    candidate: candidate("The Boxer", ["Simon and Garfunkel"]),
    bucket: "confident",
  },
  {
    name: "featuring credit only on one side",
    source: song("Song (feat. Nova)", ["Aster", "Nova"]),
    candidate: candidate("Song", ["Aster"]),
    bucket: "confident",
  },
  {
    name: "featuring credit in the artist string",
    source: song("Song", ["Aster", "Nova"]),
    candidate: candidate("Song", ["Aster feat. Nova"]),
    bucket: "confident",
  },
  {
    name: "trailing featuring credit",
    source: song("Song - feat. Nova", ["Aster"]),
    candidate: candidate("Song", ["Aster"]),
    bucket: "confident",
  },
  {
    name: "2011 remaster suffix",
    source: song("Song - 2011 Remaster", ["Aster"]),
    candidate: candidate("Song", ["Aster"]),
    bucket: "confident",
  },
  {
    name: "remastered parenthetical",
    source: song("Song (Remastered)", ["Aster"]),
    candidate: candidate("Song", ["Aster"]),
    bucket: "confident",
  },
  {
    name: "radio edit parenthetical",
    source: song("Song (Radio Edit)", ["Aster"]),
    candidate: candidate("Song", ["Aster"]),
    bucket: "confident",
  },
  {
    name: "album version parenthetical",
    source: song("Song (Album Version)", ["Aster"]),
    candidate: candidate("Song", ["Aster"]),
    bucket: "confident",
  },
  {
    name: "title word order",
    source: song("Midnight City", ["M83"]),
    candidate: candidate("City Midnight", ["M83"]),
    bucket: "confident",
  },
  {
    name: "a dropped article in the title",
    source: song("The Less I Know the Better", ["Tame Impala"]),
    candidate: candidate("Less I Know Better", ["Tame Impala"]),
    bucket: "confident",
  },
  {
    name: "a dropped article in the artist",
    source: song("Blinding Lights", ["The Weeknd"]),
    candidate: candidate("Blinding Lights", ["Weeknd"]),
    bucket: "confident",
  },
  {
    name: "a one-character typo in the title",
    source: song("Midnight Citty", ["M83"]),
    candidate: candidate("Midnight City", ["M83"]),
    bucket: "confident",
  },
  {
    name: "three seconds of duration rounding",
    source: song("Song", ["Aster"], { durationMs: 210_000 }),
    candidate: candidate("Song", ["Aster"], { durationMs: 211_000 }),
    bucket: "confident",
  },
  {
    name: "ten seconds of duration drift",
    source: song("Song", ["Aster"], { durationMs: 210_000 }),
    candidate: candidate("Song", ["Aster"], { durationMs: 220_000 }),
    bucket: "confident",
  },
  {
    name: "unknown duration on both sides",
    source: song("Song", ["Aster"], { durationMs: null }),
    candidate: candidate("Song", ["Aster"], { durationMs: null }),
    bucket: "confident",
  },
  {
    name: "a different album with the same recording",
    source: song("Song", ["Aster"], { album: "Neon Harbour" }),
    candidate: candidate("Song", ["Aster"], { album: "Neon Harbour (Deluxe)" }),
    bucket: "confident",
  },
  {
    name: "a soundtrack credit for the artist",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song", ["Aster", "The Silver Screen Orchestra"]),
    bucket: "confident",
  },
  {
    name: "ISRC equality overrides a different title",
    source: song("Song", ["Aster"], { isrc: "USRC17607839" }),
    candidate: candidate("Completely Different Words", ["Someone Else"], {
      isrc: "US-RC1-76-07839",
    }),
    bucket: "confident",
  },
  {
    name: "ISRC equality with no other evidence",
    source: song("Song", ["Aster"], { isrc: "GBAYE0601498" }),
    candidate: candidate("Song (Remix)", ["Other"], {
      isrc: "GBAYE0601498",
      durationMs: 400_000,
    }),
    bucket: "confident",
  },
  {
    name: "Japanese title",
    source: song("夜に駆ける", ["YOASOBI"]),
    candidate: candidate("夜に駆ける", ["YOASOBI"]),
    bucket: "confident",
  },
  {
    name: "Cyrillic title",
    source: song("Кино", ["Земфира"]),
    candidate: candidate("Кино", ["Земфира"]),
    bucket: "confident",
  },
  {
    name: "Korean title",
    source: song("봄날", ["방탄소년단"]),
    candidate: candidate("봄날", ["방탄소년단"]),
    bucket: "confident",
  },
  {
    name: "Spanish accents in the artist",
    source: song("Despacito", ["Luis Fonsi", "Daddy Yankee"]),
    candidate: candidate("Despacito", ["Luis Fonsi"]),
    bucket: "confident",
  },
  {
    name: "YouTube official audio by a non-Topic channel",
    source: song("Song", ["Aster"]),
    candidate: candidate("Aster - Song (Official Audio)", [], {
      service: "youtube-music",
      channel: "AsterVEVO",
      album: null,
    }),
    bucket: "confident",
  },
  {
    name: "YouTube Topic channel with a plain title",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song", [], {
      service: "youtube-music",
      channel: "Aster - Topic",
      album: null,
    }),
    bucket: "confident",
  },
  {
    name: "YouTube Topic channel with an artist prefix in the title",
    source: song("Song", ["Aster"]),
    candidate: candidate("Aster - Song", [], {
      service: "youtube-music",
      channel: "Aster - Topic",
      album: null,
    }),
    bucket: "confident",
  },
  {
    name: "YouTube official video variant",
    source: song("Song", ["Aster"]),
    candidate: candidate("Aster - Song (Official Video)", [], {
      service: "youtube-music",
      channel: "AsterVEVO",
      album: null,
    }),
    bucket: "confident",
  },
  {
    name: "YouTube lyric upload",
    source: song("Song", ["Aster"]),
    candidate: candidate("Aster - Song (Lyrics)", [], {
      service: "youtube-music",
      channel: "Lyrics Zone",
      album: null,
    }),
    bucket: "confident",
  },
  {
    name: "YouTube Topic channel in the artist field",
    source: song("Midnight City", ["M83"]),
    candidate: candidate("Midnight City", ["M83 - Topic"], {
      service: "youtube-music",
      album: null,
    }),
    bucket: "confident",
  },  {
    name: "a live take is not the studio take",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song (Live)", ["Aster"]),
    bucket: "review",
  },
  {
    name: "a live take at a venue is still a live take",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song - Live at Wembley", ["Aster"]),
    bucket: "review",
  },
  {
    name: "a remix is not the original",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song (Nova Remix)", ["Aster"]),
    bucket: "review",
  },
  {
    name: "an acoustic version",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song (Acoustic)", ["Aster"]),
    bucket: "review",
  },
  {
    name: "an instrumental version",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song (Instrumental)", ["Aster"]),
    bucket: "review",
  },
  {
    name: "a karaoke version",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song (Karaoke Version)", ["Aster"]),
    bucket: "review",
  },
  {
    name: "a cover version",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song (Cover)", ["Aster"]),
    bucket: "review",
  },
  {
    name: "a sped-up version",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song (Sped Up)", ["Aster"]),
    bucket: "review",
  },
  {
    name: "a slowed version",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song (Slowed + Reverb)", ["Aster"]),
    bucket: "review",
  },
  {
    name: "a demo version",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song (Demo)", ["Aster"]),
    bucket: "review",
  },
  {
    name: "a live version against a remaster",
    source: song("Song (Live)", ["Aster"]),
    candidate: candidate("Song - 2011 Remaster", ["Aster"]),
    bucket: "review",
  },
  {
    name: "the same live take from two services",
    source: song("Song (Live)", ["Aster"]),
    candidate: candidate("Song - Live at Wembley", ["Aster"]),
    bucket: "confident",
  },
  {
    name: "the same song by a different artist",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song", ["Completely Different Band"]),
    bucket: "review",
  },
  {
    name: "a part two with the same opening title",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song Part 2", ["Aster"]),
    bucket: "review",
  },
  {
    name: "a four-minute candidate for a three-and-a-half-minute track",
    source: song("Song", ["Aster"], { durationMs: 210_000 }),
    candidate: candidate("Song", ["Aster"], { durationMs: 250_000 }),
    bucket: "review",
  },
  {
    name: "a different album and a different duration",
    source: song("Song", ["Aster"], { album: "Neon Harbour", durationMs: 210_000 }),
    candidate: candidate("Song", ["Aster"], { album: "Some Other Record", durationMs: 250_000 }),
    bucket: "review",
  },
  {
    name: "a re-recording with a longer outro",
    source: song("Song", ["Aster"], { durationMs: 210_000 }),
    candidate: candidate("Song (Taylor's Version)", ["Aster"], { durationMs: 235_000 }),
    bucket: "review",
  },
  {
    name: "a medley with the same title",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song (Medley)", ["Aster"], { durationMs: 480_000 }),
    bucket: "missing",
  },
  {
    name: "live against remix, two flags apart",
    source: song("Song (Live)", ["Aster"]),
    candidate: candidate("Song (Nova Remix)", ["Aster"]),
    bucket: "missing",
  },
  {
    name: "an entirely different song",
    source: song("Midnight City", ["M83"]),
    candidate: candidate("Bohemian Rhapsody", ["Queen"]),
    bucket: "missing",
  },
  {
    name: "a different song by the same artist",
    source: song("Midnight City", ["M83"]),
    candidate: candidate("Outro", ["M83"]),
    bucket: "missing",
  },
  {
    name: "the same title by an unrelated artist, far in duration",
    source: song("Intro", ["M83"], { durationMs: 90_000 }),
    candidate: candidate("Intro", ["An Unrelated Band"], { durationMs: 300_000 }),
    bucket: "missing",
  },
  {
    name: "a different Japanese song",
    source: song("夜に駆ける", ["YOASOBI"]),
    candidate: candidate("群青", ["YOASOBI"]),
    bucket: "missing",
  },
  {
    name: "a different Cyrillic song",
    source: song("Кино", ["Земфира"]),
    candidate: candidate("Хочешь?", ["Земфира"]),
    // The same artist, album and duration with a different title is worth a
    // human glance rather than an automatic copy.
    bucket: "review",
  },
  {
    name: "a podcast episode that shares a title",
    source: song("Episode 42", ["Aster"]),
    candidate: candidate("Episode 42: The One With the Tape", ["Aster Podcast"]),
    bucket: "review",
  },
  {
    name: "an orchestral arrangement",
    source: song("Song", ["Aster"]),
    candidate: candidate("Song (Orchestral Arrangement)", ["The Silver Screen Orchestra"], {
      durationMs: 330_000,
    }),
    bucket: "missing",
  },
  {
    name: "a different language version",
    source: song("Song", ["Aster"]),
    candidate: candidate("Chanson", ["Aster"]),
    bucket: "review",
  },
  {
    name: "a title that only shares a common word",
    source: song("Love Story", ["Aster"], { durationMs: 210_000 }),
    candidate: candidate("Story of My Life", ["Another Band"], {
      durationMs: 260_000,
      album: "A Different Record",
    }),
    bucket: "missing",
  },
  {
    name: "a spoken-word intro with the same artist",
    source: song("Intro", ["Aster"], { durationMs: 30_000 }),
    candidate: candidate("Interlude", ["Aster"], { durationMs: 45_000 }),
    bucket: "review",
  },
];

describe("score", () => {
  const seen = new Set<string>();

  for (const testCase of cases) {
    it(`${testCase.name} → ${testCase.bucket}`, () => {
      const value = score(testCase.source, testCase.candidate);

      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(1);
      expect(bucket(value)).toBe(testCase.bucket);
    });

    seen.add(testCase.name);
  }

  it("covers at least sixty distinct real-world shapes", () => {
    expect(cases.length).toBeGreaterThanOrEqual(60);
    expect(seen.size).toBe(cases.length);
  });

  it("gives ISRC equality a perfect score regardless of everything else", () => {
    const value = score(
      song("Song", ["Aster"], { isrc: "USRC17607839" }),
      candidate("Unrelated", ["Nobody"], { isrc: "usrc17607839", durationMs: 10_000 }),
    );

    expect(value).toBe(1);
  });

  it("does not penalise a duration within three seconds", () => {
    const base = score(song("Song", ["Aster"], { durationMs: 210_000 }), candidate("Song", ["Aster"], { durationMs: 210_000 }));
    const rounded = score(song("Song", ["Aster"], { durationMs: 210_000 }), candidate("Song", ["Aster"], { durationMs: 211_000 }));

    expect(rounded).toBe(base);
  });

  it("penalises a duration forty seconds away heavily", () => {
    const exact = score(song("Song", ["Aster"], { durationMs: 210_000 }), candidate("Song", ["Aster"], { durationMs: 210_000 }));
    const far = score(song("Song", ["Aster"], { durationMs: 210_000 }), candidate("Song", ["Aster"], { durationMs: 250_000 }));

    expect(exact - far).toBeGreaterThan(0.1);
  });

  it("does not penalise a remaster label", () => {
    const plain = score(song("Song", ["Aster"]), candidate("Song", ["Aster"]));
    const remastered = score(song("Song - 2011 Remaster", ["Aster"]), candidate("Song", ["Aster"]));

    expect(remastered).toBe(plain);
  });

  it("penalises a live label by a quarter", () => {
    const plain = score(song("Song", ["Aster"]), candidate("Song", ["Aster"]));
    const live = score(song("Song (Live)", ["Aster"]), candidate("Song", ["Aster"]));

    expect(plain - live).toBeCloseTo(0.25, 5);
    expect(bucket(live)).not.toBe("confident");
  });

  it("penalises a YouTube official video by 0.05", () => {
    const audio = score(
      song("Song", ["Aster"]),
      candidate("Aster - Song (Official Audio)", [], {
        service: "youtube-music",
        channel: "AsterVEVO",
        album: null,
      }),
    );
    const video = score(
      song("Song", ["Aster"]),
      candidate("Aster - Song (Official Video)", [], {
        service: "youtube-music",
        channel: "AsterVEVO",
        album: null,
      }),
    );

    expect(audio - video).toBeCloseTo(0.05, 5);
  });
});

describe("durationCloseness", () => {
  it("is one within three seconds", () => {
    expect(durationCloseness(210_000, 213_000)).toBe(1);
  });

  it("falls linearly to zero at thirty seconds", () => {
    expect(durationCloseness(210_000, 220_500)).toBeCloseTo(0.722, 2);
    expect(durationCloseness(210_000, 240_000)).toBe(0);
    expect(durationCloseness(210_000, 300_000)).toBe(0);
  });

  it("is neutral when a duration is unknown", () => {
    expect(durationCloseness(null, 210_000)).toBe(0.5);
    expect(durationCloseness(210_000, undefined)).toBe(0.5);
    expect(durationCloseness(0, 210_000)).toBe(0.5);
  });
});

describe("bucket", () => {
  it("is confident at or above 0.90", () => {
    expect(bucket(1)).toBe("confident");
    expect(bucket(0.9)).toBe("confident");
  });

  it("is review from 0.70 to just below 0.90", () => {
    expect(bucket(0.899)).toBe("review");
    expect(bucket(0.7)).toBe("review");
  });

  it("is missing below 0.70", () => {
    expect(bucket(0.699)).toBe("missing");
    expect(bucket(0)).toBe("missing");
  });
});

describe("isrc matching", () => {
  it("ignores separators and case", () => {
    expect(normaliseIsrc(" us-rc1-76-07839 ")).toBe("USRC17607839");
    expect(isrcMatches("US-RC1-76-07839", "usrc17607839")).toBe(true);
  });

  it("does not match when either side is missing", () => {
    expect(isrcMatches(null, "USRC17607839")).toBe(false);
    expect(isrcMatches("", "")).toBe(false);
  });
});

describe("parseYoutubeTitle", () => {
  it("parses artist and title out of a non-Topic upload", () => {
    expect(parseYoutubeTitle("Aster - Song (Official Audio)", "AsterVEVO")).toEqual({
      title: "Song",
      artist: "Aster",
      audio: true,
      video: false,
    });
  });

  it("takes the artist from a Topic channel instead of the title", () => {
    expect(parseYoutubeTitle("Song (Official Audio)", "Aster - Topic")).toEqual({
      title: "Song",
      artist: "Aster",
      audio: true,
      video: false,
    });
  });

  it("keeps a dash that belongs to the song", () => {
    expect(parseYoutubeTitle("Aster - Song - Part 2", "AsterVEVO")).toEqual({
      title: "Song - Part 2",
      artist: "Aster",
      audio: false,
      video: false,
    });
  });

  it("does not mistake a version label for an artist", () => {
    expect(parseYoutubeTitle("Song - 2011 Remaster", null)).toEqual({
      title: "Song - 2011 Remaster",
      artist: null,
      audio: false,
      video: false,
    });
  });

  it("marks a video upload", () => {
    expect(parseYoutubeTitle("Aster - Song (Official Video)", "AsterVEVO").video).toBe(true);
  });
});

describe("rankCandidates", () => {
  it("orders by score first", () => {
    const source = song("Song", ["Aster"]);
    const ranked = rankCandidates(source, [
      candidate("Song", ["Aster"], { durationMs: 250_000, isrc: "USRC17607839", popularity: 90 }),
      candidate("Song", ["Aster"], { durationMs: 210_000 }),
    ]);

    expect(ranked[0]?.candidate.durationMs).toBe(210_000);
  });

  it("prefers a candidate with an ISRC on an otherwise equal score", () => {
    const source = song("Song", ["Aster"]);
    const ranked = rankCandidates(source, [
      candidate("Song", ["Aster"], { durationMs: 210_000 }),
      candidate("Song", ["Aster"], { durationMs: 210_000, isrc: "USRC17607839" }),
    ]);

    expect(ranked[0]?.candidate.isrc).toBe("USRC17607839");
  });

  it("prefers the closer duration on an otherwise equal score", () => {
    const source = song("Song", ["Aster"], { durationMs: 210_000 });
    const ranked = rankCandidates(source, [
      candidate("Song", ["Aster"], { durationMs: 211_000 }),
      candidate("Song", ["Aster"], { durationMs: 210_000 }),
    ]);

    expect(ranked[0]?.candidate.durationMs).toBe(210_000);
  });

  it("prefers the more popular candidate when everything else ties", () => {
    const source = song("Song", ["Aster"], { durationMs: 210_000 });
    const ranked = rankCandidates(source, [
      candidate("Song", ["Aster"], { durationMs: 210_000, popularity: 10 }),
      candidate("Song", ["Aster"], { durationMs: 210_000, popularity: 80 }),
    ]);

    expect(ranked[0]?.candidate.popularity).toBe(80);
  });

  it("prefers an official audio upload over a plain one", () => {
    const source = song("Song", ["Aster"], { durationMs: 210_000 });
    const ranked = rankCandidates(source, [
      candidate("Aster - Song", [], {
        service: "youtube-music",
        channel: "AsterFanClub",
        durationMs: 210_000,
        album: null,
      }),
      candidate("Aster - Song (Official Audio)", [], {
        service: "youtube-music",
        channel: "AsterVEVO",
        durationMs: 210_000,
        album: null,
      }),
    ]);

    expect(ranked[0]?.candidate.title).toBe("Aster - Song (Official Audio)");
  });

  it("prefers a Topic upload whose channel arrives as the artist", () => {
    const source = song("Midnight City", ["M83"], {
      durationMs: 243_000,
      album: null,
    });
    const topic = candidate("Midnight City", ["M83 - Topic"], {
      service: "youtube-music",
      durationMs: 243_000,
      album: null,
    });
    const plain = candidate("Midnight City", ["M83"], {
      service: "youtube-music",
      durationMs: 243_000,
      album: null,
    });
    const ranked = rankCandidates(source, [plain, topic]);

    expect(ranked[0]?.candidate).toBe(topic);
    expect(ranked[0]?.score).toBe(ranked[1]?.score);
  });  it("keeps the original order when nothing separates the candidates", () => {
    const source = song("Song", ["Aster"]);
    const first = candidate("Song", ["Aster"]);
    const second = candidate("Song", ["Aster"]);
    const ranked = rankCandidates(source, [first, second]);

    expect(ranked[0]?.candidate).toBe(first);
    expect(ranked[1]?.candidate).toBe(second);
  });
});