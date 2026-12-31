import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { parseBabytime } from "../../src/import/babytime.ts";
import { type ImportItem, mapEntries } from "../../src/import/map.ts";
import {
  type BabiaEntry,
  batches,
  isAsSent,
  lastMoment,
  MAX_BATCH,
  planImport,
} from "../../src/import/plan.ts";
import { splitMixed } from "../../src/import/nara.ts";
import type { NeutralEntry } from "../../src/import/types.ts";
import { babiaEntry, MINA, sample } from "./household.ts";

/** Before every record of the samples. */
const FROM = "2026-09-04T00:00:00Z";
const AT = "2026-09-05T10:30:00+09:00";
const source = { file: "a.txt", line: 1 };
const NONE = new Map<string, string>();

const map = (...entries: NeutralEntry[]) =>
  mapEntries(entries, { app: "babytime", babyId: MINA }).items;
const korean = () => {
  const name = "activity_Dubu_202609_asc.txt";
  return map(...parseBabytime(name, readFileSync(sample(name)), "Asia/Seoul").entries);
};

let count = 0;
const has = (entry: Partial<BabiaEntry> & Pick<BabiaEntry, "type" | "at">) =>
  babiaEntry({ id: `e${count++}`, ...entry });
const plan = (items: ImportItem[], ...existing: BabiaEntry[]) =>
  planImport(items, existing, NONE, FROM);
const did = (items: ImportItem[], ...existing: BabiaEntry[]) =>
  plan(items, ...existing).actions.map((each) =>
    each.action === "skip" ? (each.differs ?? "skip") : each.action,
  );

describe("what is in Babia already", () => {
  test("is skipped, and the plan says where it differs", () => {
    const feed = { type: "feed", amountUnit: "ml" } as const;
    const items = korean();
    const { actions, onlyInBabia } = plan(
      items,
      has({ ...feed, at: "2026-09-05T01:30:20Z", amount: 30, label: "formula" }),
      has({ ...feed, at: "2026-09-05T03:00:00Z", amount: 60, label: "Breast milk" }),
      has({ type: "diaper", at: "2026-09-05T23:59:00Z", diaperKind: "wet" }),
    );
    const skipped = actions.filter((a) => a.action === "skip");
    expect(skipped.map((a) => [a.item.entry.type, a.differs])).toEqual([
      ["bottle", undefined],
      ["bottle", "45 ml in the export, 60 ml in Babia"],
    ]);
    // The memo beside the first bottle is not in Babia, so it still goes in.
    expect(actions[actions.indexOf(skipped[0]!) + 1]).toMatchObject({ action: "create" });
    expect(onlyInBabia.map((e) => e.type)).toEqual(["diaper"]);
  });

  test("of two bottles in one minute, the one in Babia is the one skipped", () => {
    const bottle = (milk: "formula" | "breast milk", amount: number) =>
      ({ kind: "bottle", milk, amount, unit: "ml", at: AT, source }) as const;
    const items = map(bottle("breast milk", 50), bottle("formula", 40));
    const there = has({ type: "feed", at: AT, amount: 40, amountUnit: "ml", label: "Formula" });
    expect(did(items, there)).toEqual(["create", "skip"]);
  });

  test("a bottle of two milks can be there as one", () => {
    const amount = { amount: 60, unit: "ml" } as const;
    const items = map(
      ...splitMixed([
        {
          kind: "bottle",
          milk: "mixed",
          amount: 100,
          unit: "ml",
          parts: { breastMilk: amount, formula: { amount: 40, unit: "ml" } },
          id: "1",
          at: AT,
          source,
        },
      ]),
    );
    expect(items).toHaveLength(2);
    const there = (ml: number, label = "Formula") =>
      has({ type: "feed", at: AT, amount: ml, amountUnit: "ml", label });
    const whole = (ml: number) =>
      `60 ml "Breast milk" and 40 ml "Formula" in the export, one bottle of ${ml} ml in Babia`;
    expect(did(items, there(100))).toEqual([whole(100), whole(100)]);
    // With another amount it can still be the whole bottle: named, not added.
    expect(did(items, there(90))).toEqual([whole(90), whole(90)]);
    // Another bottle of that minute has the amount, so the feed is that one.
    const single = map({
      kind: "bottle",
      milk: "formula",
      amount: 120,
      unit: "ml",
      at: AT.replace("30:00", "30:45"),
      source: { file: "a.txt", line: 9 },
    });
    expect(did([...items, ...single], there(120, "Similac"))).toEqual([
      "create",
      "create",
      '"Formula" in the export, "Similac" in Babia',
    ]);
    // Only one of the milks is there.
    expect(did(items, there(40))).toEqual(["create", "skip"]);
    expect(did(items, there(60, "Breast milk"), there(40))).toEqual(["skip", "skip"]);
  });

  test("a medicine has Babia's spelling of its name", () => {
    const items = map({
      kind: "medicine",
      medicine: "Gas-Drop",
      dose: 0.3,
      doseUnit: "ml",
      at: AT,
      source,
    });
    const dose = { doseAmount: 0.3, doseUnit: "ml" };
    expect(did(items, has({ type: "meds", at: AT, label: "Gas drops", ...dose }))).toEqual([
      "skip",
    ]);
    expect(did(items, has({ type: "meds", at: AT, label: "Tylenol", ...dose }))).toEqual([
      "create",
    ]);
  });

  test("a difference in the name, the unit, or the words is named, never hidden", () => {
    const items = map(
      { kind: "bottle", milk: "formula", amount: 120, unit: "ml", at: AT, source },
      { kind: "bath", durationMin: 10, at: AT, source },
    );
    expect(
      did(
        items,
        has({ type: "feed", at: AT, amount: 2, amountUnit: "oz", label: "Similac" }),
        has({ type: "note", at: AT, noteKind: "bath" }),
      ),
    ).toEqual([
      '120 ml in the export, 2 oz in Babia; "Formula" in the export, "Similac" in Babia',
      "other words",
    ]);
  });

  test("another note of the same minute does not keep a memo out", () => {
    const [, memo] = map({
      kind: "bottle",
      milk: "formula",
      amount: 50,
      unit: "ml",
      memo: "spit up",
      at: AT,
      source,
    });
    const note = (text: string) => has({ type: "note", at: AT, noteKind: "feeding", note: text });
    expect(did([memo!], note("new bottle"))).toEqual(["create"]);
    expect(did([memo!], note("new bottle"), note("spit up"))).toEqual(["skip"]);
  });
});

describe("a nursing feed", () => {
  const feed = (fields: object = {}) =>
    map({
      kind: "breastfeeding",
      side: "left then right",
      leftMin: 8,
      rightMin: 7,
      at: AT,
      source,
      ...fields,
    } as NeutralEntry);
  const nursing = { leftMinutes: 8, rightMinutes: 7, lastSide: "right", running: false };

  test("is the same one with the same minutes, side, and words", () => {
    expect(did(feed(), has({ type: "nursing", at: AT, nursing }))).toEqual(["skip"]);
    expect(
      did(
        feed(),
        has({
          type: "nursing",
          at: AT,
          nursing: { ...nursing, leftMinutes: 12, lastSide: "left" },
        }),
      ),
    ).toEqual([
      "8 min left in the export, 12 min in Babia; right side last in the export, left in Babia",
    ]);
    expect(did(feed(), has({ type: "nursing", at: AT, note: "sleepy", nursing }))).toEqual([
      "other words",
    ]);
  });

  test("is there already as the note that an older import made of it", () => {
    const text = "Breastfed 15 min (left then right, left 8, right 7)";
    const note = has({ type: "note", at: AT, noteKind: "feeding", note: text });
    expect(did(feed(), note)).toEqual(["skip"]);
    expect(did(feed(), { ...note, note: "Breastfed" })).toEqual(["create"]);
  });

  test("of one side has that side as the last one in Babia", () => {
    const [{ entry }] = feed({ side: "left", rightMin: undefined }) as [ImportItem];
    const one = { leftMinutes: 8, rightMinutes: null, running: false };
    const there = (lastSide: string | null) =>
      has({ type: "nursing", at: AT, nursing: { ...one, lastSide } });
    expect(isAsSent(entry, there("left"))).toBe(true);
    expect(isAsSent(entry, there(null))).toBe(false);
  });

  test("with a last side that a parent added is not as it was sent", () => {
    const [{ entry }] = feed({ side: "both" }) as [ImportItem];
    const there = has({ type: "nursing", at: AT, nursing: { ...nursing, lastSide: null } });
    expect(isAsSent(entry, there)).toBe(true);
    expect(isAsSent(entry, { ...there, nursing })).toBe(false);
  });

  test("that ends on the side where it began says so", () => {
    const [item] = feed({ side: undefined, lastSide: "left" });
    expect(item!.entry).toMatchObject({ left_minutes: 8, right_minutes: 7, last_side: "left" });
  });

  test("cannot go in beside a timer that it reaches into", () => {
    const timer = (at: string) =>
      has({ type: "nursing", at, nursing: { ...nursing, running: true } });
    // 15 minutes, from 01:30 UTC.
    expect(plan(feed(), timer("2026-09-05T01:40:00Z")).blocked).toHaveLength(1);
    expect(plan(feed(), timer("2026-09-05T01:45:00Z")).blocked).toHaveLength(0);
    const bare = feed({ leftMin: undefined, rightMin: undefined, side: "left" });
    expect(plan(bare, timer("2026-09-05T01:39:00Z")).blocked).toHaveLength(1);
    expect(plan(bare, timer("2026-09-05T01:41:00Z")).blocked).toHaveLength(0);
    expect(lastMoment(feed()[0]!.entry)).toBe(Date.parse("2026-09-05T01:45:00Z"));
  });
});

test("a nap still open in Babia is in the way of all that comes after it", () => {
  const naps = korean().filter(({ entry }) => entry.type === "nap");
  expect(naps.length).toBeGreaterThan(1);
  const long = plan(naps, has({ type: "sleep", at: "2026-08-01T00:00:00Z" }));
  expect(long.blocked).toHaveLength(naps.length);
  // It is not one of the entries in the time of the export.
  expect(long.onlyInBabia).toEqual([]);
  const first = plan(naps, has({ type: "sleep", at: naps[0]!.entry.at }));
  expect(first.actions[0]!.action).toBe("skip");
  expect(first.blocked.map(({ item }) => item)).toEqual(naps.slice(1));
  const over = has({ type: "sleep", at: naps[0]!.entry.at, endedAt: "2026-12-01T00:00:00Z" });
  expect(plan(naps, over).blocked).toEqual([]);
});

test("only an entry that is as it was sent counts as this import's", () => {
  const [{ entry }] = map({
    kind: "bottle",
    milk: "formula",
    amount: 120,
    unit: "ml",
    at: AT,
    source,
  }) as [ImportItem];
  const there = has({ type: "feed", at: AT, amount: 120, amountUnit: "ml", label: "Formula" });
  expect(isAsSent(entry, there)).toBe(true);
  expect(isAsSent(entry, { ...there, amount: 121 })).toBe(false);
  // 120 ml shows as 4.1 oz, and 4 oz is another amount.
  expect(isAsSent(entry, { ...there, amount: 4.1, amountUnit: "oz" })).toBe(true);
  expect(isAsSent(entry, { ...there, amount: 4, amountUnit: "oz" })).toBe(false);
  expect(isAsSent(entry, { ...there, note: "half" })).toBe(false);
  expect(isAsSent(entry, { ...there, at: "2026-09-05T01:30:35Z" })).toBe(false);
  expect(isAsSent(entry, { ...there, at: "2026-09-05T05:30:00Z" })).toBe(false);
});

test("a call holds 20 entries at most and never splits a record", () => {
  const items = korean();
  const calls = batches([...items, ...items]);
  expect(calls.flat()).toHaveLength(items.length * 2);
  for (const call of calls) {
    expect(call.length).toBeLessThanOrEqual(MAX_BATCH);
    expect(call[0]!.role).toBe("main");
  }
  const big = Array.from({ length: MAX_BATCH + 1 }, () => items[0]!);
  expect(() => batches(big)).toThrow(/more than one call takes/);
});
