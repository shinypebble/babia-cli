import { describe, expect, test } from "bun:test";
import { batches, planImport, type BabiaEntry } from "../../src/import/plan.ts";
import { mapEntries, type BatchEntry } from "../../src/import/map.ts";
import { dropRepeats, parseCsv, parseNaraText, splitMixed } from "../../src/import/nara.ts";

const NAME = "export_narababy_mina_20261003.csv";
const path = `${import.meta.dir}/../fixtures/${NAME}`;
const text = await Bun.file(path).text();
const parsed = parseNaraText(NAME, text);
const map = (entries = parsed.entries) =>
  mapEntries(splitMixed(entries), { app: "nara", babyId: "b" });

/** 7:30:05 on October 1 in Los Angeles is 14:30:05 UTC. */
const at = (time: string, day = "01") =>
  new Date(`2026-10-${day}T${time.length === 5 ? `${time}:00` : time}-07:00`).toISOString();

/** The export with one cell changed, in the first row that has the old text. */
const edited = (from: string, to: string) => {
  expect(text).toContain(from);
  return () => parseNaraText(NAME, text.replace(from, to));
};

test("every record becomes the entries the parent was told about", () => {
  const { items, unsupported } = map();
  const bottle = { type: "bottle", new_name: true } as const;
  const note = (time: string, note_kind: string, words?: string, day?: string) =>
    ({
      type: "note",
      at: at(time, day),
      note_kind,
      ...(words ? { text: words } : {}),
    }) as BatchEntry;
  const sunny = { ...bottle, amount: 3.5, unit: "oz", label: "Sunny, Gentle" } as const;
  const breast = { ...bottle, label: "Breast milk" } as const;
  const nursing = { type: "nursing" } as const;
  expect(items.map((i) => i.entry)).toEqual([
    { ...sunny, at: at("07:30:05") },
    { ...sunny, at: at("07:30:40") },
    { ...bottle, at: at("09:00"), amount: 90, unit: "ml", label: "Breast milk" },
    note("09:00", "feeding", 'Said "more"\nthen slept'),
    { ...breast, at: at("10:00"), amount: 2, unit: "oz" },
    { ...sunny, at: at("10:00"), amount: 1.5 },
    { ...breast, at: at("11:00"), amount: 60, unit: "ml" },
    { ...sunny, at: at("11:00"), amount: 1 },
    note("12:00", "feeding", "Breast milk bottle, 0 ml"),
    note("12:30", "feeding", "Breast milk bottle, no amount recorded"),
    { ...bottle, at: at("13:00"), amount: 2, unit: "oz", label: "Milk" },
    { ...nursing, at: at("14:00"), left_minutes: 5, right_minutes: 10, last_side: "left" },
    { ...nursing, at: at("14:30"), left_minutes: 10 },
    note("15:00", "feeding", "Breastfed"),
    { ...nursing, at: at("16:00"), left_minutes: 15 },
    { ...bottle, at: at("16:00"), amount: 1, unit: "oz", label: "Breast milk" },
    note("16:00", "feeding", "Sleepy"),
    { type: "diaper", at: at("17:00"), kind: "wet" },
    { type: "diaper", at: at("17:10"), kind: "both" },
    note("17:10", "poop", "Poop color: green yellow\nPoop texture: mush\nRash\nA lot"),
    { type: "nap", at: at("18:00"), ended_at: at("19:30:30") },
    note("20:00", "sleep", "Nap started, no end time recorded"),
    note("21:00", "bath"),
    note("21:30", "general", "Walk/Outdoor time"),
    {
      type: "meds",
      at: at("22:00"),
      medicine: "Gas Drop",
      new_name: true,
      dose: 0.3,
      unit: "ml",
    },
    note("22:10", "health", "Nasal Spray, no dose recorded"),
    note("00:00", "health", "Vaccines: DTaP, HepB", "02"),
    note("00:00", "general", "Baby first: First smile", "02"),
    { type: "weight", at: at("00:00", "02"), pounds: 9.9375 },
    note("00:00", "health", "Height 21.26 in, Head Size 15 in", "02"),
    note("00:00", "health", "Height 22 in", "03"),
  ]);
  expect(unsupported.map((u) => u.source.kind)).toEqual(["pumping"]);
  expect(parsed.babyName).toBe("Mina");
});

test("keys are ones log_entries takes, each its own, also for records that say the same", () => {
  const keys = map().items.map((i) => i.key);
  expect(new Set(keys).size).toBe(keys.length);
  for (const key of keys) expect(key).toMatch(/^nara:[\w.:-]{1,123}$/);
  expect(map(parseNaraText("other.csv", text).entries).items.map((i) => i.key)).toEqual(keys);
});

test("what the parser does not know stops the import, with the line and no words of the parent", () => {
  for (const [from, to, reason] of [
    ['"Baby First"', '"Potty"', "unknown type"],
    ['"Formula","","",', '"Juice","","",', "unknown bottle type"],
    ['"3.5","FLOZ"', '"3.5","CUP"', 'cannot read the unit of "Formula Volume"'],
    ['"3.5","FLOZ"', '"","CUP"', 'cannot read the unit of "Formula Volume"'],
    ['"9.9375","LB"', '"","G"', 'cannot read the unit of "Weight"'],
    ['"2026-10-01 07:30:05"', '"2026-10-01 08:30:05"', "two different times"],
    ['"Gas Drop, 0.3 (ML)"', '"Gas Drop, 0.3 (PUFF)"', "unknown dose unit"],
    ['"Gas Drop, 0.3 (ML)"', '"Gas Drop, 0.3 (toString)"', "unknown dose unit"],
    ['"Gas Drop, 0.3 (ML)"', '"Gas Drop, 1 (ML)\nVitamin D, 2 (ML)"', "more than one medicine"],
    ['"Gas Drop, 0.3 (ML)"', '"Gas Drop, 0.001 (ML)"', "no dose that Babia takes"],
    ['"Gas Drop, 0.3 (ML)"', `"${"x".repeat(81)}, 1 (ML)"`, "medicine's name is too long"],
    ['"Sunny, Gentle"', `"${"x".repeat(81)}"`, "formula's name is too long"],
    ['"9.9375","LB"', '"0.2","KG"', "no weight that Babia takes"],
    ['"Gas Drop, 0.3 (ML)",""', '"Gas Drop, 0.3 (ML)","99"', '"[Medical] Temperature" is filled'],
    ['"c-1","t-02"', '"c-2","t-02"', "more than one baby"],
    ['"t-02"', '"t-01"', "two records have the same key"],
    ['"_activityKey"', '"_other"', "not a Nara export"],
  ] as const)
    expect(edited(from, to), reason).toThrow(reason);
  // The note in the row above takes two lines, and the count goes on after it.
  expect(edited('"60","ML"', '"60","CUP"')).toThrow(`${NAME}:7:`);
  let thrown: unknown;
  try {
    edited('"90","ML"', '"90","CUP"')();
  } catch (error) {
    thrown = error;
  }
  expect(String(thrown)).toContain("cannot read the unit");
  expect(String(thrown)).not.toContain("more");
});

test("a mixed bottle with one amount says which is missing", () => {
  const { entries } = edited('"1.5","FLOZ"', '"",""')();
  const found = map(entries).items.filter((i) => i.entry.at === at("10:00"));
  expect(found.map((i) => i.entry)).toMatchObject([
    { type: "bottle", amount: 2, unit: "oz" },
    { text: "Breast milk 2 oz, Sunny, Gentle with no amount recorded" },
  ]);
});

describe("a bottle of breast milk and formula", () => {
  const mixed = parsed.entries.find((e) => e.kind === "bottle" && e.milk === "mixed");
  if (mixed?.kind !== "bottle" || !mixed.parts) throw new Error("a mixed bottle in the fixture");

  test("becomes two bottles in one call, and its note stays once", () => {
    const { items } = map([{ ...mixed, memo: "Hungry" }]);
    expect(items.map((i) => i.entry)).toMatchObject([
      { type: "bottle", label: "Breast milk", amount: 2 },
      { type: "note", text: "Hungry" },
      { type: "bottle", label: "Sunny, Gentle", amount: 1.5 },
    ]);
    expect(new Set(items.map((i) => i.key)).size).toBe(3);
    expect(new Set(items.map((i) => i.source.source)).size).toBe(1);
  });

  test("stays one when Babia would not take each half", () => {
    const tiny = { amount: 5, unit: "ml" } as const;
    for (const whole of [
      { ...mixed, parts: { ...mixed.parts, formula: tiny } },
      { ...mixed, parts: { ...mixed.parts, breastMilk: tiny } },
      { ...mixed, parts: { breastMilk: { amount: 60, unit: "ml" as const } } },
      { ...mixed, label: "F".repeat(81) },
    ])
      expect(splitMixed([whole])).toEqual([whole]);
  });
});

test("a breastfeeding's length comes from its seconds, not from its rounded sides", () => {
  const { entries } = edited('"300","600"', '"90","90"')();
  const found = map(entries).items.find((i) => i.entry.at === at("14:00"));
  // The rounded sides make 4, and a minute more is no pause.
  expect(found?.entry).toEqual({
    type: "nursing",
    at: at("14:00"),
    left_minutes: 2,
    right_minutes: 2,
    last_side: "left",
  });
  expect(found?.older).toMatchObject({
    text: "Breastfed 3 min (right then left, left 2, right 2)",
  });
});

test("a sleep whose length and end disagree stops the import", () => {
  expect(edited('"5430"', '"60"')).toThrow("the length and the end disagree");
  // The clock can put the end of an empty sleep just before its start.
  const early = `"2026-10-01 17:59:30","${Date.parse(at("17:59:30"))}"`;
  const end = `"2026-10-01 19:30:30","${Date.parse(at("19:30:30"))}"`;
  const empty = text.replace(end, early).replace('"5430"', '"0"');
  expect(empty).toContain(early);
  expect(() => parseNaraText(NAME, empty)).not.toThrow();
});

test("a sleep with a length and no end stops the import", () => {
  const end = `"2026-10-01 19:30:30","${Date.parse(at("19:30:30"))}"`;
  expect(edited(end, '"",""')).toThrow("a length and no end");
});

test("a broken CSV stops the import", () => {
  expect(() => parseCsv("a.csv", '"a","b')).toThrow("never ends");
  expect(() => parseCsv("a.csv", '"a"b,c')).toThrow("a quote in the wrong place");
  expect(parseCsv("a.csv", 'a,"b ""c"""\r\n\r\n,\n').map((r) => [r.line, r.cells])).toEqual([
    [1, ["a", 'b "c"']],
    [3, ["", ""]],
  ]);
});

describe("records logged twice", () => {
  const [first, second] = parsed.entries;
  if (first?.kind !== "bottle" || second?.kind !== "bottle") throw new Error("two bottles first");

  test("one of two equal bottles in a minute stays", () => {
    const left = dropRepeats(parsed.entries);
    expect(left.length).toBe(parsed.entries.length - 1);
    expect(left).toContain(first);
    expect(left).not.toContain(second);
  });

  test("the one with a note stays, and two notes both stay", () => {
    const noted = { ...second, memo: "Spat up" };
    expect(dropRepeats([first, noted])).toEqual([noted]);
    expect(dropRepeats([noted, first])).toEqual([noted]);
    expect(dropRepeats([{ ...first, memo: "Hungry" }, noted]).length).toBe(2);
    // The later one stays, so what came between is now before it.
    const between = { ...first, id: "x", amount: 1, at: at("07:30:10") };
    const later = { ...noted, at: at("07:30:40") };
    expect(dropRepeats([first, between, later])).toEqual([between, later]);
  });

  test("a combo feed keeps its bottle", () => {
    const combo = parsed.entries.filter((e) => e.id?.startsWith("t-12:"));
    const again = combo.map((e) => ({ ...e, id: e.id!.replace("t-12", "t-99") }));
    expect(dropRepeats([...combo, ...again]).length).toBe(4);
  });

  test("each different note stays once", () => {
    const said = (memo: string, id: string) => ({ ...first, memo, id });
    const left = dropRepeats([said("A", "1"), said("B", "2"), said("B", "3"), first]);
    expect(left.map((e) => e.id)).toEqual(["1", "2"]);
  });

  test("another amount, milk, or minute is another bottle", () => {
    // Two people wrote one bottle down in two units.
    expect(dropRepeats([first, { ...second, amount: 105, unit: "ml" }]).length).toBe(1);
    for (const other of [
      { ...second, amount: 4 },
      // 1.5 ml apart, but one person's two numbers.
      { ...second, amount: 3.55 },
      { ...second, milk: "breast milk" as const },
      { ...second, at: at("07:31") },
    ])
      expect(dropRepeats([first, other]).length).toBe(2);
  });
});

/** A weight in Babia at the time of the fixture's. */
const saved = (weightGrams: number): BabiaEntry => ({
  id: "w",
  babyId: "b",
  type: "note",
  at: at("00:00", "02"),
  endedAt: null,
  amount: null,
  amountUnit: null,
  diaperKind: null,
  label: null,
  note: null,
  noteKind: "weight",
  doseAmount: null,
  doseUnit: null,
  weightGrams,
});

test("a weight that Babia has is skipped, and another weight is named", () => {
  const items = map().items.filter((i) => i.entry.type === "weight");
  const plan = (grams: number) =>
    planImport(items, [saved(grams)], new Map(), at("07:30")).actions[0];
  expect(plan(4508)).toEqual({ action: "skip", item: items[0]!, existingId: "w" });
  const worded = planImport(
    items,
    [{ ...saved(4508), note: "At the doctor" }],
    new Map(),
    at("07:30"),
  );
  // A second send does not take such a weight into the list, so an undo leaves it.
  expect(worded.actions[0]).toMatchObject({ differs: "words beside it" });
  expect(plan(4509)).toMatchObject({ differs: "4508 g in the export, 4509 g in Babia" });
  expect(plan(4600)).toMatchObject({ differs: "4508 g in the export, 4600 g in Babia" });
});

test("a vaccine is not taken for another health note of that minute", () => {
  const items = map().items.filter((i) => i.source.kind === "note" && i.source.about === "health");
  const other = { ...saved(1), noteKind: "health", note: "Runny nose", weightGrams: null };
  expect(planImport(items, [other], new Map(), at("07:30")).actions.map((a) => a.action)).toEqual([
    "create",
    "create",
  ]);
});

test("a recorded dose of 0 is kept", () => {
  const { entries } = edited("Gas Drop, 0.3 (ML)", "Gas Drop, 0 (ML)")();
  const found = map(entries).items.find((i) => i.source.kind === "medicine");
  expect(found?.entry).toMatchObject({ type: "note", text: "Gas Drop, 0 ml" });
});

test("a record's entries travel in one call", () => {
  const { items } = map();
  const combo = items.findIndex((i) => i.source.id === "t-12:breast");
  // Whatever comes before it, both halves of a combo feed are in one call.
  for (let from = 0; from <= combo; from++) {
    const padding = Array.from({ length: 19 }, () => {
      const item = items[0]!;
      return { ...item, source: { ...item.source, source: { ...item.source.source } } };
    });
    {
      const calls = batches([...padding, ...items.slice(from)]);
      const holding = calls.filter((c) => c.some((i) => i.source.id?.startsWith("t-12:")));
      expect(holding.length).toBe(1);
      for (const call of calls) expect(call.length).toBeLessThanOrEqual(20);
    }
  }
});

test("a feed keeps the side that Nara says it ended on", () => {
  const cells = '"RIGHT","LEFT.nonTimer","300","600"';
  const fed = (to: string) =>
    map(edited(cells, to)().entries).items.find(({ entry }) => entry.at === at("14:00"))!.entry;
  // Left, right, and left again.
  expect(fed('"LEFT","LEFT","300","600"')).toMatchObject({
    left_minutes: 5,
    right_minutes: 10,
    last_side: "left",
  });
  // Where it began does not say where it ended.
  expect(fed('"LEFT","","",""')).toMatchObject({ type: "note", text: "Breastfed (began left)" });
  expect(fed('"","LEFT","",""')).toMatchObject({ type: "nursing", last_side: "left" });
  // The last side has no time.
  expect(fed('"RIGHT","LEFT","","600"')).toEqual({
    type: "nursing",
    at: at("14:00"),
    right_minutes: 10,
    last_side: "left",
  });
});
