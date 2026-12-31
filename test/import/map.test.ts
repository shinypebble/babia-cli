import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mergeExports, parseBabytime } from "../../src/import/babytime.ts";
import {
  mapEntries as map,
  type MapOptions,
  sourceHash,
  type BatchEntry,
} from "../../src/import/map.ts";
import { parseNaraText, splitMixed } from "../../src/import/nara.ts";
import type { NeutralEntry } from "../../src/import/types.ts";
import oldKeys from "../fixtures/old-keys.json";

const bytes = (name: string) => readFileSync(`${import.meta.dir}/../fixtures/${name}`);
const babytime = (name: string, tz: string) => parseBabytime(name, bytes(name), tz);
const korean = () => babytime("activity_Dubu_202609_asc.txt", "Asia/Seoul").entries;
const mapEntries = (entries: NeutralEntry[], options: Partial<MapOptions> = {}) =>
  map(entries, { app: "babytime", babyId: "b", ...options });

const at = (time: string) => `2026-09-05T${time}:00+09:00`;

describe("a Korean export", () => {
  test("every record becomes the entries the parent was told about", () => {
    const { items, unsupported } = mapEntries(korean(), { babyId: "b" });
    expect(unsupported).toEqual([]);
    const bottle = { type: "bottle", unit: "ml", new_name: true } as const;
    const note = (time: string, note_kind: string, text?: string) =>
      ({ type: "note", at: at(time), note_kind, ...(text ? { text } : {}) }) as BatchEntry;
    expect(items.map((i) => i.entry)).toEqual([
      { ...bottle, at: at("10:30"), amount: 30, label: "Formula" },
      note("10:30", "feeding", "잘 먹음\n둘째 줄"),
      note("11:00", "feeding", "Formula bottle, no amount recorded"),
      // Babia takes no bottle under 10 ml.
      note("11:30", "feeding", "Formula bottle, 5 ml"),
      { ...bottle, at: at("12:00"), amount: 45, label: "Breast milk" },
      { type: "diaper", at: at("12:30"), kind: "both" },
      note("12:30", "poop", "Poop color: mustard yellow\n많이"),
      { type: "diaper", at: at("13:00"), kind: "wet" },
      { type: "diaper", at: at("13:30"), kind: "dirty" },
      note("13:30", "poop", "Poop color: olive green"),
      { type: "nursing", at: at("14:00"), left_minutes: 8, right_minutes: 7 },
      { type: "nursing", at: at("15:00"), left_minutes: 20, text: "사진" },
      note("16:00", "feeding", "Breastfed"),
      note("16:30", "feeding", "Breastfed 30 min (left then right, left 12)"),
      { type: "nap", at: at("17:30"), ended_at: at("18:30") },
      note("17:30", "sleep", "1: 깨다 다시 잠"),
      note("18:40", "sleep", "Nap started, no end time recorded"),
      note("19:00", "bath", "Bath, 10 min"),
      note("19:15", "bath"),
      note("19:20", "general", "기록B (10 min): 산책"),
      note("19:40", "general", "기록A"),
      note("19:50", "general", "터미타임"),
      { type: "nap", at: "2026-09-30T23:00:00+09:00", ended_at: "2026-10-01T05:00:00+09:00" },
    ]);
  });

  test("a photo is kept as a file name, out of the memo", () => {
    const photos = korean().filter((e) => e.photo);
    expect(photos).toMatchObject([
      { photo: "20260905_1500_breast_feeding_1_0.jpg", memo: "사진", side: "left" },
    ]);
  });
});

describe("keys", () => {
  const bottle: NeutralEntry = {
    kind: "bottle",
    milk: "formula",
    at: at("10:30"),
    amount: 30,
    unit: "ml",
    source: { file: "a.txt", line: 1 },
  };

  test("are ones log_entries takes, each its own", () => {
    const keys = mapEntries(korean(), { babyId: crypto.randomUUID() }).items.map((i) => i.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^[\w.:-]{1,128}$/);
  });

  test("do not depend on the file, and do depend on the baby and the record", () => {
    const moved = { ...bottle, source: { file: "b.txt", line: 9 } };
    expect(sourceHash(moved, "b")).toBe(sourceHash(bottle, "b"));
    expect(sourceHash(bottle, "twin")).not.toBe(sourceHash(bottle, "b"));
    expect(sourceHash({ ...bottle, amount: 35 }, "b")).not.toBe(sourceHash(bottle, "b"));
  });
});

test("a named formula keeps its name in a note", () => {
  const bottle = { kind: "bottle", milk: "formula", label: "Similac", at: at("10:30") } as const;
  const source = { file: "a.txt", line: 1 };
  const { items } = mapEntries([{ ...bottle, amount: 5, unit: "ml", source }], { babyId: "b" });
  expect(items[0]!.entry).toMatchObject({ text: "Similac bottle, 5 ml" });
});

test("a medicine with no dose is a note, so Babia adds no usual dose", () => {
  const source = { file: "a.txt", line: 1 };
  const meds = { kind: "medicine", medicine: "Vitamin D", at: at("10:30"), source } as const;
  const { items } = mapEntries([meds, { ...meds, dose: 2 }, { ...meds, dose: 1, doseUnit: "ml" }], {
    babyId: "b",
  });
  expect(items.map((i) => i.entry)).toMatchObject([
    { type: "note", note_kind: "health", text: "Vitamin D, no dose recorded" },
    { type: "note", note_kind: "health", text: "Vitamin D, 2, unit not recorded" },
    { type: "meds", medicine: "Vitamin D", dose: 1, unit: "ml" },
  ]);
});

/** What a breastfeeding becomes, without its time. */
function fed(fields: Partial<Extract<NeutralEntry, { kind: "breastfeeding" }>>) {
  const source = { file: "a.txt", line: 1 };
  const { items } = mapEntries([{ kind: "breastfeeding", at: at("10:30"), source, ...fields }]);
  expect(items).toHaveLength(1);
  const { at: _at, ...entry } = items[0]!.entry;
  return entry as Record<string, unknown>;
}

test("a feed with minutes for its sides is a nursing entry", () => {
  const nursing = { type: "nursing" };
  expect(fed({ side: "left", durationMin: 20 })).toEqual({ ...nursing, left_minutes: 20 });
  expect(fed({ side: "right", rightMin: 8 })).toEqual({ ...nursing, right_minutes: 8 });
  expect(fed({ side: "both", leftMin: 8, rightMin: 7 })).toEqual({
    ...nursing,
    left_minutes: 8,
    right_minutes: 7,
  });
  expect(fed({ side: "left then right", leftMin: 8, rightMin: 7, memo: "calm" })).toEqual({
    ...nursing,
    left_minutes: 8,
    right_minutes: 7,
    last_side: "right",
    text: "calm",
  });
  // A pause between the sides stays in words.
  expect(fed({ side: "both", leftMin: 8, rightMin: 7, durationMin: 25, memo: "calm" })).toEqual({
    ...nursing,
    left_minutes: 8,
    right_minutes: 7,
    text: "25 min in total\ncalm",
  });
  expect(fed({ side: "right" })).toEqual({ ...nursing, last_side: "right" });
});

test("a feed whose sides nobody can know stays a note", () => {
  const note = (text: string) => ({ type: "note", note_kind: "feeding", text });
  expect(fed({})).toEqual(note("Breastfed"));
  expect(fed({ durationMin: 20 })).toEqual(note("Breastfed 20 min"));
  expect(fed({ side: "both", durationMin: 20 })).toEqual(note("Breastfed 20 min (both sides)"));
  expect(fed({ side: "left then right", durationMin: 30, leftMin: 12 })).toEqual(
    note("Breastfed 30 min (left then right, left 12)"),
  );
  expect(fed({ side: "left", leftMin: 0 })).toMatchObject({ type: "nursing", last_side: "left" });
  expect(fed({ side: "left", leftMin: 0, durationMin: 25 })).toMatchObject({
    type: "nursing",
    last_side: "left",
    text: "25 min in total",
  });
  // Eight minutes on one side are no total.
  expect(fed({ side: "both", leftMin: 8 })).toEqual(note("Breastfed (both sides, left 8)"));
  expect(fed({ side: "left", leftMin: 5, rightMin: 5 })).toEqual(
    note("Breastfed 10 min (marked left, left 5, right 5)"),
  );
  expect(fed({ side: "left", durationMin: 241 })).toMatchObject({ type: "note" });
});

test("a poop color that has no name goes in as its code", () => {
  const source = { file: "a.txt", line: 1 };
  const diaper = { kind: "diaper", diaperKind: "dirty", at: at("10:30"), source } as const;
  const { items } = mapEntries([{ ...diaper, stoolColor: "123456" }]);
  expect(items[1]!.entry).toMatchObject({ note_kind: "poop", text: "Poop color: #123456" });
});

test("a food is a note, with its amount in words", () => {
  const source = { file: "a.txt", line: 1 };
  const food = { kind: "baby-food", food: "Rice", at: at("10:30"), source } as const;
  const { items, unsupported } = mapEntries([{ ...food, amountText: "30 (ml)" }]);
  expect(items[0]!.entry).toMatchObject({ text: "Baby food, Rice, 30 (ml)" });
  expect(unsupported).toEqual([]);
});

/**
 * Babia tells a second import of the same records by their keys. These are the
 * keys that the import tool before this one gave the sample files, and families
 * were imported with it. A new or renamed field in a reader changes them all.
 */
test("each record keeps the key that the older tool gave it", () => {
  const nara = "export_narababy_mina_20261003.csv";
  const chicago = (name: string) => babytime(name, "America/Chicago");
  const now = {
    dubu: mapEntries(korean(), { babyId: "baby-1" }),
    mina: mapEntries(
      mergeExports([chicago("activity_Mina_202609.txt"), chicago("activity_Mina_202610.txt")]),
      { babyId: "baby-1" },
    ),
    nara: mapEntries(splitMixed(parseNaraText(nara, bytes(nara).toString()).entries), {
      app: "nara",
      babyId: "baby-1",
    }),
  };
  let nursing = 0;
  for (const [name, { items }] of Object.entries(now)) {
    // A memo of a feed was a part of its note, so the older tool made one entry too.
    const keys = items.map(({ key, entry, older }) => {
      if (entry.type !== "nursing") return [key, entry.type, entry.at];
      nursing++;
      // Another key: Babia refuses an old one that comes back with other words.
      expect(key).toEndWith(":nursing");
      return [key.replace(/nursing$/, "main"), older!.type, older!.at];
    });
    expect([name, keys]).toEqual([
      name,
      oldKeys[name as keyof typeof oldKeys].map((each) => each.slice(0, 3)),
    ]);
  }
  expect(nursing).toBe(6);
});
