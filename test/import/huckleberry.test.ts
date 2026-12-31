import { describe, expect, test } from "bun:test";
import { mergeExports } from "../../src/import/babytime.ts";
import { parseHuckleberryText } from "../../src/import/huckleberry.ts";
import { type BatchEntry, mapEntries } from "../../src/import/map.ts";
import { dropRepeats } from "../../src/import/nara.ts";

const NAME = "huckleberry_made_up.csv";
const text = await Bun.file(`${import.meta.dir}/../fixtures/${NAME}`).text();
const ZONE = "America/Chicago";
const HEADER = text.split("\n")[0]!;

/** The made-up rows, with the columns in the export's order. */
const read = (rows: string[], zone = ZONE) =>
  parseHuckleberryText(NAME, [HEADER, ...rows].join("\n"), zone);
const row = (...cells: string[]) => cells.map((cell) => `"${cell}"`).join(",");
const map = (entries = mergeExports([parseHuckleberryText(NAME, text, ZONE)])) =>
  mapEntries(entries, { app: "huckleberry", babyId: "b" });
const at = (time: string, day = "01") => `2026-10-${day}T${time}:00-05:00`;

test("every row becomes the entries the parent was told about", () => {
  const { items, unsupported } = map();
  const note = (time: string, note_kind: string, words: string, day?: string) =>
    ({ type: "note", at: at(time, day), note_kind, text: words }) as BatchEntry;
  const bottle = { type: "bottle", new_name: true } as const;
  const milk = { ...bottle, amount: 95, unit: "ml", label: "Breast milk" } as const;
  const d = "02";
  expect(items.map(({ entry }) => entry)).toEqual([
    { type: "nursing", at: at("07:00"), left_minutes: 7, right_minutes: 12, text: "Sleepy" },
    { type: "nursing", at: at("08:00"), right_minutes: 12 },
    note("09:00", "feeding", "Breastfed"),
    { ...milk, at: at("09:30") },
    { ...milk, at: at("09:30") },
    note("10:00", "feeding", "Formula bottle, no amount recorded"),
    { ...bottle, at: at("10:30"), amount: 4.5, unit: "oz", label: "Formula" },
    { type: "diaper", at: at("12:00"), kind: "both" },
    note("12:00", "poop", "Poop: small\nPee: medium\nPoop color: yellow\nUsed cream"),
    { type: "diaper", at: at("12:05"), kind: "dirty" },
    note("12:05", "poop", "Poop: large\nPoop color: brown\nPoop texture: runny\nDiaper rash"),
    { type: "diaper", at: at("12:10"), kind: "wet" },
    { type: "nap", at: at("13:00"), ended_at: at("14:11") },
    note(
      "13:00",
      "sleep",
      "Fell asleep: Happy, under 10 minutes\nWhere: Nursing\nWoke up: Upset\nLoud truck, then\nquiet",
    ),
    { type: "nap", at: at("20:00"), ended_at: at("05:30", d) },
    {
      type: "meds",
      at: at("07:30", d),
      medicine: "Tylenol",
      new_name: true,
      dose: 1.25,
      unit: "ml",
    },
    note("07:30", "general", "After the shots", d),
    {
      type: "meds",
      at: at("07:40", d),
      medicine: "Vitamin D",
      new_name: true,
      dose: 2,
      unit: "drop",
    },
    note("07:45", "health", "Vitamin D, no dose recorded", d),
    note("08:00", "general", 'Tummy time (5 min): Rolled "almost" over', d),
    note("09:00", "health", "Height: 62cm", d),
    { type: "weight", at: at("09:00", "03"), kilograms: 6.01 },
    note("09:00", "health", "Height: 62.5cm, Head size: 41cm", "03"),
  ]);
  expect(unsupported).toMatchObject([
    { source: { kind: "pumping", total: { amount: 105, unit: "ml" }, durationMin: 15 } },
  ]);
  expect(new Set(items.map(({ key }) => key)).size).toBe(items.length);
});

test("a row that the reader does not know is named and left out", () => {
  expect(parseHuckleberryText(NAME, text, ZONE).unread).toEqual([
    { line: 2, type: "Solids", problem: "unknown type" },
    { line: 3, type: "Growth", problem: "cannot read a weight in lbs.oz" },
    { line: 17, type: "Feed", problem: "unknown milk" },
  ]);
});

test("the same bottle twice in a minute can be one", () => {
  const merged = mergeExports([parseHuckleberryText(NAME, text, ZONE)]);
  expect(merged.length - dropRepeats(merged).length).toBe(1);
});

describe("one row that is not as expected is left out, and the others stay", () => {
  const good = row("Diaper", "2026-10-01 12:10", "", "", "", "", "Pee", "");
  const breast = (right: string, left: string, length: string, end = "2026-10-01 07:30") =>
    row("Feed", "2026-10-01 07:00", end, length, right, "Breast", left, "");
  test.each([
    [
      breast("00:12R", "00:12L", "00:20", "2026-10-01 07:40"),
      "the two sides and the duration disagree",
    ],
    [breast("", "", ""), "a start and an end, but no duration"],
    [breast("", "00:00L", "00:00"), "a start and an end, but no duration"],
    [
      row("Meds", "2026-10-01 07:00", "2026-10-01 07:30", "", "2ml", "Tylenol", "", ""),
      "an end that is not the start",
    ],
    [breast("", "00:00L", "00:20"), "the two sides and the duration disagree"],
    [breast("00:12R", "00:05R", "00:17"), 'cannot read the side in "End Condition"'],
    [breast("00:12", "", "00:12"), 'cannot read the side in "Start Condition"'],
    [breast("00:40R", "", "00:40", "2026-10-01 07:12"), "the duration and the times disagree"],
    [
      row("Sleep", "2026-10-01 07:00", "2026-10-01 08:00", "02:00", "", "", "", ""),
      "the duration and the times disagree",
    ],
    [
      row("Sleep", "2026-10-01 09:00", "2026-10-01 08:00", "", "", "", "", ""),
      "the end is before the start",
    ],
    [
      row("Sleep", "2026-10-01 09:00", "2026-10-01 09:00", "00:00", "", "", "", ""),
      "no time between the start and the end",
    ],
    [
      row(
        "Sleep",
        "2026-10-01 07:00",
        "2026-10-01 08:00",
        "01:00",
        "",
        "Crib",
        "",
        "a".repeat(1995),
      ),
      "the text is too long for Babia",
    ],
    ...["Dry", "Both:large", "Pee, poo:large", "Both, pee:small pee:large"].map((said) => [
      row("Diaper", "2026-10-01 12:10", "", "", "", "", said, ""),
      'cannot read "End Condition"',
    ]),
    [
      row("Diaper", "2026-10-01 12:10", "2026-10-01 12:11", "", "", "", "Pee", ""),
      '"End" is filled, and the parser does not read it',
    ],
    [
      row("Diaper", "10/01/2026 12:10", "", "", "", "", "Pee", ""),
      'cannot read the time in "Start"',
    ],
    [
      row("Diaper", "2026-02-30 12:10", "", "", "", "", "Pee", ""),
      'cannot read the time in "Start"',
    ],
    [
      row("Diaper", "2026-13-01 12:10", "", "", "", "", "Pee", ""),
      'cannot read the time in "Start"',
    ],
    [
      row("Feed", "2026-10-01 07:00", "", "", "Formula", "Bottle", "2cups", ""),
      'cannot read the unit in "End Condition"',
    ],
    [
      row("Meds", "2026-10-01 07:00", "", "", "2puffs", "Albuterol", "", ""),
      'cannot read the unit in "Start Condition"',
    ],
    [row("Meds", "2026-10-01 07:00", "", "", "2ml", "", "", ""), "no medicine name"],
    [row("Growth", "2026-10-01 07:00", "", "", "601kg", "", "", ""), "no weight that Babia takes"],
    [row("Sleep", "2026-10-01 07:00", "", "01:30", "", "", "", ""), "a duration and no end"],
    [row("constructor", "2026-10-01 07:00", "", "", "", "", "", ""), "unknown type"],
    [`"Diaper","2026-10-01 12:10"`, "2 cells in a table of 8 columns"],
  ])("%s", (bad, problem) => {
    const { entries, unread } = read([bad, good]);
    expect(unread).toMatchObject([{ line: 2, problem }]);
    expect(entries).toHaveLength(1);
  });
});

test("a problem never repeats the parent's words", () => {
  const { unread } = read([
    row("Meds", "2026-10-01 07:00", "", "", "secret words", "Secret", "", "secret"),
    row("Diaper", "2026-10-01 07:00", "", "", "", "", "secret", "secret"),
    row("Growth", "2026-10-01 07:00", "", "", "12 secret", "", "", "secret"),
    row("Meds", "2026-10-01 07:00", "", "", "12 secret", "Secret", "", "secret"),
    row("Feed", "2026-10-01 07:00", "", "", "Formula", "Bottle", "12 secret", "secret"),
    row("Secret", "2026-10-01 07:00", "", "", "", "", "", ""),
    `"Secret"`,
  ]);
  expect(unread).toHaveLength(7);
  expect(unread!.at(-1)!.type).toBe("other");
  expect(JSON.stringify(unread).toLowerCase()).not.toContain("secret");
});

test("a feed under a minute on each side keeps its total", () => {
  const feed = (right: string, left: string) =>
    row("Feed", "2026-10-01 08:00", "2026-10-01 08:01", "00:01", right, "Breast", left, "");
  const { entries } = read([feed("00:00R", "00:00L"), feed("", "00:00L")]);
  expect(map(entries).items.map(({ entry }) => entry)).toEqual([
    { type: "note", at: at("08:00"), note_kind: "feeding", text: "Breastfed 1 min (both sides)" },
    { type: "nursing", at: at("08:00"), left_minutes: 1 },
  ]);
});

test("a feed that is there twice is one, and a pause is no nursing time", () => {
  const feed = (length: string) =>
    row("Feed", "2026-10-01 07:00", "2026-10-01 07:40", length, "00:12R", "Breast", "00:07L", "");
  const twice = mergeExports([read([feed("00:20"), feed("00:20")])]);
  const entry = { type: "nursing", at: at("07:00"), left_minutes: 7, right_minutes: 12 };
  expect(map(twice).items.map((item) => item.entry)).toEqual([entry] as BatchEntry[]);
  // With no duration, the 40 minutes from start to end are not in the entry.
  expect(map(read([feed("")]).entries).items[0]!.entry).toEqual(entry as BatchEntry);
});

test("a feed under a minute can cross one minute on the clock", () => {
  const feed = row(
    "Feed",
    "2026-10-01 07:00",
    "2026-10-01 07:01",
    "00:00",
    "",
    "Breast",
    "00:00L",
    "",
  );
  // It is there twice, and it is one feed.
  expect(map(mergeExports([read([feed, feed])])).items.map(({ entry }) => entry)).toEqual([
    { type: "nursing", at: at("07:00"), left_minutes: 0, last_side: "left" },
  ]);
});

test("a sleep that nobody ended is no nap, because the export does not say", () => {
  const { entries } = read([row("Sleep", "2026-10-01 20:00", "", "", "", "Crib", "", "")]);
  expect(map(entries).items.map(({ entry }) => entry)).toEqual([
    {
      type: "note",
      at: at("20:00"),
      note_kind: "sleep",
      text: "Sleep started, no end time recorded\nWhere: Crib",
    },
  ]);
});

describe("when the clocks change", () => {
  const sleep = (start: string, end: string, length: string) =>
    row("Sleep", start, end, length, "", "", "", "");
  test("the length says which of two moments it was", () => {
    const { entries } = read([sleep("2026-11-01 00:30", "2026-11-01 01:30", "02:00")]);
    expect(entries).toMatchObject([
      { at: "2026-11-01T00:30:00-05:00", endedAt: "2026-11-01T01:30:00-06:00" },
    ]);
    expect(entries[0]!.source.twoMoments).toBeUndefined();
  });
  test("a sleep from the first 01:30 to the second is one hour", () => {
    const { entries } = read([sleep("2026-11-01 01:30", "2026-11-01 01:30", "01:00")]);
    expect(entries).toMatchObject([
      { at: "2026-11-01T01:30:00-05:00", endedAt: "2026-11-01T01:30:00-06:00" },
    ]);
  });
  test("a feed with a pause takes the end that leaves room for it", () => {
    const feed = row(
      "Feed",
      "2026-11-01 01:10",
      "2026-11-01 01:35",
      "00:45",
      "00:45R",
      "Breast",
      "",
      "",
    );
    const { entries, unread } = read([feed]);
    expect(unread).toEqual([]);
    expect(entries).toMatchObject([{ at: "2026-11-01T01:10:00-05:00", rightMin: 45 }]);
  });
  test("a time with no length takes the first moment, and says so", () => {
    const { entries } = read([row("Diaper", "2026-11-01 01:30", "", "", "", "", "Pee", "")]);
    expect(entries).toMatchObject([
      { at: "2026-11-01T01:30:00-05:00", source: { twoMoments: true } },
    ]);
  });
  test("a time that no clock showed is left out", () => {
    const { unread } = read([row("Diaper", "2026-03-08 02:30", "", "", "", "", "Pee", "")]);
    expect(unread![0]!.problem).toContain("the clocks went forward");
    // People copy it into public reports.
    expect(unread![0]!.problem).not.toContain(ZONE);
  });
});

test("another file is refused", () => {
  expect(() => parseHuckleberryText(NAME, "Type,Start\nFeed,x", ZONE)).toThrow(
    "not a Huckleberry export",
  );
  expect(() => parseHuckleberryText(NAME, "", ZONE)).toThrow("not a Huckleberry export");
  const joined = HEADER.replace('"End Condition","Notes"', '"End Condition,Notes"');
  expect(joined).not.toBe(HEADER);
  expect(() => parseHuckleberryText(NAME, joined, ZONE)).toThrow("not a Huckleberry export");
});

test("the keys stay as they are, because a second import finds the entries by them", () => {
  // Never change these: a new key saves a family's log a second time.
  expect(
    map()
      .items.slice(0, 5)
      .map(({ key }) => key),
  ).toMatchInlineSnapshot(`
    [
      "huckleberry:59eb950dd5c33bbab41d21468084bab3:nursing",
      "huckleberry:23d023c2250e00002e0f7c3dd7b0ccb5:nursing",
      "huckleberry:62b94e1fc0f333581b6e4936852bb67a:main",
      "huckleberry:78a88c418d09d1e1c2682449e1170c0c:main",
      "huckleberry:af6a68e524467ec9d79ed79f123fc3f5:main",
    ]
  `);
});
