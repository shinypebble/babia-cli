/**
 * Parser for the CSV export of the Huckleberry baby tracker, one file for each child.
 *
 * Eight columns serve every type, so a column's meaning depends on its row: in
 * "Duration", a diaper has the color of the poop. The layout comes from public
 * examples of exports from 2023 to 2025, in metric and in US units.
 *
 * The file has no time zone, no name of the baby, and no id for a record.
 *
 * A row that this parser does not know is left out and named in `unread`, never
 * guessed. A later version can then import it: its key was not used yet.
 */

import { type BatchEntry, mapEntries } from "./map.ts";
import { parseCsv } from "./nara.ts";
import { lookup, ParseError } from "./parse-error.ts";
import { momentAt, momentsOf, type WallTime } from "./timezone.ts";
import type { Amount, NeutralEntry, ParsedExport, SourceRef, UnreadRow } from "./types.ts";

const COLUMNS = [
  "Type",
  "Start",
  "End",
  "Duration",
  "Start Condition",
  "Start Location",
  "End Condition",
  "Notes",
] as const;
type Column = (typeof COLUMNS)[number];

/**
 * Huckleberry's own names for records, with some that this parser cannot read.
 * Any other word in "Type" can be the parent's, so it never goes into `unread`.
 */
const TYPES = new Set([
  "Feed",
  "Diaper",
  "Sleep",
  "Growth",
  "Meds",
  "Pump",
  "Tummy time",
  "Solids",
  "Potty",
  "Temp",
  "Temperature",
  "Bath",
]);
const MILKS: Record<string, "formula" | "breast milk"> = {
  Formula: "formula",
  "Breast Milk": "breast milk",
};
/** Babia has no name of its own for these, so the bottle keeps Huckleberry's. */
const OTHER_MILKS: Record<string, string> = {
  "Cow Milk": "Cow milk",
  "Goat Milk": "Goat milk",
  "Soy Milk": "Soy milk",
};
const DIAPERS: Record<string, "wet" | "dirty" | "both"> = {
  Pee: "wet",
  Poo: "dirty",
  Both: "both",
};
const DOSE_UNITS: Record<string, "ml" | "drop" | "tsp" | "mg" | "oz"> = {
  ml: "ml",
  drop: "drop",
  drops: "drop",
  tsp: "tsp",
  mg: "mg",
  oz: "oz",
};
/** The longest name of a medicine, and the largest dose, that Babia takes. */
const MAX_NAME = 80;
const MAX_DOSE = 1000;
/** A time less than this ahead can come from a wrong time zone, so it is no damaged row. */
const MAX_AHEAD_MS = 2 * 24 * 60 * 60_000;

class Row {
  constructor(
    private readonly file: string,
    readonly line: number,
    private readonly cells: Map<string, string>,
    private readonly timeZone: string,
  ) {}

  /** The message names a column and never holds the parent's words. */
  fail(problem: string): never {
    throw new ParseError(problem, this.file, this.line, `Type: ${this.get("Type") ?? ""}`);
  }

  get(column: Column): string | undefined {
    return this.cells.get(column)?.trim() || undefined;
  }

  /** Refuse a filled column that this type of row does not use. */
  only(...used: Column[]): void {
    for (const column of COLUMNS)
      if (!["Type", "Start", "Notes", ...used].includes(column) && this.get(column))
        this.fail(`"${column}" is filled, and the parser does not read it`);
  }

  /** "01:35" is an hour and 35 minutes. */
  minutes(column: Column, end = ""): number | undefined {
    const value = this.get(column);
    if (value === undefined) return undefined;
    const time = /^(\d{1,3}):([0-5]\d)$/.exec(
      end && value.endsWith(end) ? value.slice(0, -end.length) : value,
    );
    if (!time) this.fail(`cannot read the time in "${column}"`);
    return Number(time[1]) * 60 + Number(time[2]);
  }

  /** "120ml" */
  measured(column: Column): { amount: number; unit: string } | undefined {
    const value = this.get(column);
    if (value === undefined) return undefined;
    const found = /^(\d+(?:\.\d+)?) ?([a-z.]+)$/i.exec(value);
    if (!found) this.fail(`cannot read the amount in "${column}"`);
    return { amount: Number(found[1]), unit: found[2]!.toLowerCase() };
  }

  volume(column: Column): Amount | undefined {
    const value = this.measured(column);
    if (!value) return undefined;
    const { amount, unit } = value;
    if (unit !== "ml" && unit !== "oz") this.fail(`cannot read the unit in "${column}"`);
    return { amount, unit };
  }

  /** What the export says, with no time zone. */
  private wall(column: Column): { wall: WallTime; ms: number } | undefined {
    const value = this.get(column);
    if (value === undefined) return undefined;
    const found = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d)$/.exec(value);
    const [year, month, day, hour, minute] = (found ?? []).slice(1).map(Number);
    const wall = { year, month, day, hour, minute } as WallTime;
    const date = new Date(Date.UTC(year!, month! - 1, day, hour, minute));
    if (!found || year! < 2000 || date.toISOString().slice(0, 16) !== value.replace(" ", "T"))
      this.fail(`cannot read the time in "${column}"`);
    return { wall, ms: date.getTime() };
  }

  private moments(column: Column): string[] | undefined {
    const said = this.wall(column);
    if (!said) return undefined;
    const moments = momentsOf(said.wall, this.timeZone);
    if (!moments.length)
      this.fail(
        `no clock showed the time in "${column}", because the clocks went forward. Is the time zone correct?`,
      );
    this.notAhead(column, Date.parse(moments[0]!));
    return moments;
  }

  private notAhead(column: Column, ms: number): void {
    if (ms > Date.now() + MAX_AHEAD_MS) this.fail(`the time in "${column}" is in the future`);
  }

  /**
   * When it was. In the hour that comes twice when the clocks go back, the
   * recorded length says which one is meant. Without one it is the first, and
   * the plan names the record. `pauses`: the record can be shorter than the time
   * from its start to its end.
   *
   * If the clocks change between the start and the end, Huckleberry writes the
   * end as if they did not: "03-09 20:19" to "03-10 02:36" with "06:16", on a
   * night when no clock showed 02:36. So the time between the two on paper is
   * the real one, and only a length that says something else overrules it.
   */
  time(length?: number, pauses = false): { at: string; endedAt?: string; twoMoments?: true } {
    const starts = this.moments("Start") ?? this.fail('no "Start"');
    const end = this.wall("End");
    if (!end) return { at: starts[0]!, ...(starts.length > 1 ? { twoMoments: true } : {}) };
    // Whole minutes on both sides, so they can be one apart.
    const agrees = (span: number) =>
      length === undefined || (length - span <= 1 && (pauses || span - length <= 1));
    const span = (end.ms - this.wall("Start")!.ms) / 60_000;
    if (span >= 0 && agrees(span)) {
      const at = starts[0]!;
      const ms = Date.parse(at) + span * 60_000;
      this.notAhead("End", ms);
      const endedAt = momentAt(ms, this.timeZone);
      return { at, endedAt, ...(starts.length > 1 ? { twoMoments: true } : {}) };
    }
    const ends = this.moments("End")!;
    const all = starts.flatMap((at) =>
      ends.map((endedAt) => ({
        at,
        endedAt,
        span: (Date.parse(endedAt) - Date.parse(at)) / 60_000,
      })),
    );
    const possible = all.filter(({ span }) => span >= 0);
    if (!possible.length) this.fail("the end is before the start");
    const agreeing = possible.filter((each) => agrees(each.span));
    const [first] = agreeing;
    if (!first) this.fail("the duration and the times disagree");
    const { at, endedAt } = first;
    return { at, endedAt, ...(agreeing.length > 1 ? { twoMoments: true } : {}) };
  }
}

/** "under_10_minutes" -> "under 10 minutes" */
const words = (value: string) => value.replaceAll("_", " ");
const detail = (name: string, value: string | undefined) =>
  value === undefined ? [] : [`${name}: ${words(value)}`];

type Said = { kind: NeutralEntry["kind"] } & Record<string, unknown>;

function breastOf(row: Row): Said & { at: string; twoMoments?: true } {
  row.only("End", "Duration", "Start Condition", "Start Location", "End Condition");
  const total = row.minutes("Duration");
  const sides: { left?: number; right?: number } = {};
  for (const column of ["Start Condition", "End Condition"] as const) {
    const value = row.get(column);
    if (value === undefined) continue;
    const side = value.endsWith("R") ? "right" : value.endsWith("L") ? "left" : undefined;
    if (!side || sides[side] !== undefined) row.fail(`cannot read the side in "${column}"`);
    sides[side] = row.minutes(column, value.at(-1));
  }
  const { left, right } = sides;
  const nursed = (left ?? 0) + (right ?? 0);
  const timed = left !== undefined || right !== undefined;
  // Each side loses its seconds, so two sides can be a minute under the total.
  if (total !== undefined && timed && (nursed > total || total - nursed > 1))
    row.fail("the two sides and the duration disagree");
  const { at, endedAt = at, twoMoments } = row.time(total ?? nursed, true);
  // The time from start to end can have pauses, so it is no nursing time.
  // A feed under a minute can still cross one minute on the clock.
  const span = (Date.parse(endedAt) - Date.parse(at)) / 60_000;
  if (!total && !nursed && span > (total === undefined && !timed ? 0 : 1))
    row.fail("a start and an end, but no duration");
  // Under a minute on each side, but a minute in total: nobody can say whose it is.
  const lost = Boolean(total) && !nursed;
  // The end tells one feed that is there twice from two feeds. Without the
  // minutes beside it, the time from start to end would pass for nursing time.
  const durationMin = total || nursed;
  return {
    kind: "breastfeeding",
    at,
    ...(twoMoments ? { twoMoments } : {}),
    ...(durationMin || endedAt !== at ? { durationMin } : {}),
    ...(endedAt !== at ? { endedAt } : {}),
    ...(left !== undefined && right === undefined ? { side: "left" } : {}),
    ...(right !== undefined && left === undefined ? { side: "right" } : {}),
    ...(lost && left !== undefined && right !== undefined ? { side: "both" } : {}),
    ...(left === undefined || lost ? {} : { leftMin: left }),
    ...(right === undefined || lost ? {} : { rightMin: right }),
  };
}

function diaperOf(row: Row): Said {
  row.only("Duration", "Start Condition", "Start Location", "End Condition");
  const said = row.get("End Condition") ?? "";
  if (said === "Dry") {
    // Babia's diapers are wet, dirty or both.
    if (row.get("Duration") || row.get("Start Condition"))
      return row.fail("the color or the texture of a poop, but no poop");
    return {
      kind: "note",
      title: ["Dry diaper", row.get("Start Location")].filter(Boolean).join(", "),
    };
  }
  // "Pee", "Poo:large", or "Both, pee:large poo:small".
  const found =
    /^(?:(Pee|Poo)(?::([a-z]+))?|(Both)(?:, (pee|poo):([a-z]+)(?: (?!\4)(pee|poo):([a-z]+))?)?)$/.exec(
      said,
    );
  if (!found) return row.fail('cannot read "End Condition"');
  const [, one, size, both, first, firstSize, second, secondSize] = found;
  if (one === "Pee" && (row.get("Duration") || row.get("Start Condition")))
    return row.fail("the color or the texture of a poop, but no poop");
  const name = one ?? both;
  const sizeOf = (what: string | undefined, much: string | undefined) =>
    what && much ? [`${what.toLowerCase() === "pee" ? "Pee" : "Poop"}: ${much}`] : [];
  const details = [
    ...sizeOf(one, size),
    ...sizeOf(first, firstSize),
    ...sizeOf(second, secondSize),
    ...detail("Poop color", row.get("Duration")),
    ...detail("Poop texture", row.get("Start Condition")?.toLowerCase()),
    ...(row.get("Start Location") ? [words(row.get("Start Location")!)] : []),
  ];
  return {
    kind: "diaper",
    diaperKind: lookup(DIAPERS, name)!,
    ...(details.length ? { details } : {}),
  };
}

function growthOf(row: Row): Said {
  row.only("Start Condition", "Start Location", "End Condition");
  const weight = row.measured("Start Condition");
  // Only words. "2.46ft.in" is 2.46 feet, and reads like 2 feet 46 inches.
  const sizes = [
    ...detail("Height", row.get("Start Location")?.replace(/^([\d.]+)ft\.in$/, "$1 ft")),
    ...detail("Head size", row.get("End Condition")),
  ].join(", ");
  if (!weight) {
    if (!sizes) return row.fail("nothing was measured");
    return { kind: "note", about: "health", title: sizes };
  }
  // "10.99lbs.oz" is 10.99 pounds: exports have more than 15 after the point,
  // and ounces stop there.
  if (weight.unit !== "kg" && weight.unit !== "lbs.oz")
    return row.fail('cannot read the unit in "Start Condition"');
  const weightUnit = weight.unit === "kg" ? "kg" : "lb";
  const kilograms = weightUnit === "kg" ? weight.amount : weight.amount * 0.45359237;
  if (kilograms < 0.3 || kilograms > 30) return row.fail("no weight that Babia takes");
  return {
    kind: "weight",
    weight: weight.amount,
    weightUnit,
    ...(sizes ? { sizes } : {}),
  };
}

function medsOf(row: Row): Said {
  row.only("End", "Start Condition", "Start Location");
  const medicine = row.get("Start Location");
  if (!medicine) return row.fail("no medicine name");
  if (medicine.length > MAX_NAME) return row.fail("the medicine's name is too long for Babia");
  const { at, endedAt = at } = row.time();
  if (endedAt !== at) return row.fail("an end that is not the start");
  const dose = row.measured("Start Condition");
  if (!dose) return { kind: "medicine", medicine };
  const doseUnit = lookup(DOSE_UNITS, dose.unit);
  if (!doseUnit) return row.fail('cannot read the unit in "Start Condition"');
  if (dose.amount > MAX_DOSE || (dose.amount > 0 && dose.amount < 0.005))
    return row.fail("no dose that Babia takes");
  return { kind: "medicine", medicine, dose: dose.amount, doseUnit };
}

function saidIn(row: Row): Said {
  const type = row.get("Type");
  switch (type) {
    case "Feed": {
      const where = row.get("Start Location");
      if (where === "Breast") return breastOf(row);
      if (where !== "Bottle") return row.fail('cannot read "Start Location"');
      row.only("Start Condition", "Start Location", "End Condition");
      const milk = lookup(MILKS, row.get("Start Condition"));
      const label = lookup(OTHER_MILKS, row.get("Start Condition"));
      if (label) return { kind: "bottle", milk: "unknown", label, ...row.volume("End Condition") };
      if (!milk) return row.fail("unknown milk");
      return { kind: "bottle", milk, ...row.volume("End Condition") };
    }
    case "Diaper":
      return diaperOf(row);
    case "Sleep": {
      row.only("End", "Duration", "Start Condition", "Start Location", "End Condition");
      const details = [
        ...detail("Fell asleep", row.get("Start Condition")),
        ...detail("Where", row.get("Start Location")),
        ...detail("Woke up", row.get("End Condition")),
      ];
      const length = row.minutes("Duration");
      if (length !== undefined && !row.get("End")) return row.fail("a duration and no end");
      const { twoMoments, ...time } = row.time(length);
      if (time.endedAt === time.at) return row.fail("no time between the start and the end");
      return {
        kind: "sleep",
        ...time,
        ...(twoMoments ? { twoMoments } : {}),
        ...(details.length ? { details } : {}),
      };
    }
    case "Growth":
      return growthOf(row);
    case "Meds":
      return medsOf(row);
    case "Solids": {
      row.only("Start Condition", "End Condition");
      // "LOVED": how the baby liked it.
      const liked = row.get("End Condition")?.toLowerCase();
      return {
        kind: "baby-food",
        food: row.get("Start Condition") ?? "",
        ...(liked ? { amountText: words(liked) } : {}),
      };
    }
    case "Pump": {
      row.only("End", "Duration", "Start Condition", "End Condition");
      const [one, other] = [row.volume("Start Condition"), row.volume("End Condition")];
      const durationMin = row.minutes("Duration");
      if (one && other && one.unit !== other.unit) return row.fail("two units in one record");
      const total = one ?? other;
      const { twoMoments, ...time } = row.time(durationMin, true);
      return {
        kind: "pumping",
        ...time,
        ...(twoMoments ? { twoMoments } : {}),
        ...(durationMin ? { durationMin } : {}),
        // No example says which column is which side.
        ...(total
          ? {
              total: {
                amount: Number(((one?.amount ?? 0) + (other?.amount ?? 0)).toFixed(2)),
                unit: total.unit,
              },
            }
          : {}),
      };
    }
    case "Tummy time": {
      row.only("End", "Duration");
      const durationMin = row.minutes("Duration");
      const { twoMoments, ...time } = row.time(durationMin);
      return {
        kind: "note",
        title: "Tummy time",
        ...time,
        ...(twoMoments ? { twoMoments } : {}),
        ...(durationMin === undefined ? {} : { durationMin }),
      };
    }
    default:
      return row.fail("unknown type");
  }
}

/**
 * `problemOf` says why Babia refuses an entry, with none of the parent's words.
 * Its row then stays out, so that one bad row does not stop the import.
 */
export function parseHuckleberryText(
  file: string,
  text: string,
  timeZone: string,
  problemOf: (entry: BatchEntry) => string | undefined,
  maxRows?: number,
): ParsedExport {
  const [header, ...rows] = parseCsv(file, text, maxRows);
  const columns = (header?.cells ?? []).map((cell) => cell.trim());
  if (columns.length !== COLUMNS.length || COLUMNS.some((name, i) => columns[i] !== name))
    throw new ParseError(
      "not a Huckleberry export: the columns are other ones",
      file,
      1,
      "(header)",
    );
  const entries: NeutralEntry[] = [];
  const unread: UnreadRow[] = [];
  for (const { line, cells } of rows) {
    const row = new Row(
      file,
      line,
      new Map(columns.map((column, i) => [column, cells[i] ?? ""])),
      timeZone,
    );
    try {
      if (cells.length !== columns.length)
        row.fail(`${cells.length} cells in a table of ${columns.length} columns`);
      const { twoMoments, ...said } = saidIn(row) as Said & { twoMoments?: true; at?: string };
      const time = said.at === undefined ? row.time() : undefined;
      const source: SourceRef = {
        file,
        line,
        ...(twoMoments || time?.twoMoments ? { twoMoments: true } : {}),
      };
      const memo = row.get("Notes");
      const entry = {
        ...(time ? { at: time.at } : {}),
        ...said,
        ...(memo ? { memo } : {}),
        source,
      } as NeutralEntry;
      for (const { entry: made } of mapEntries([entry], { app: "huckleberry", babyId: "" }).items) {
        const problem = problemOf(made);
        if (problem) row.fail(problem);
      }
      entries.push(entry);
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      const type = row.get("Type") ?? "";
      unread.push({ line, type: TYPES.has(type) ? type : "other", problem: error.problem });
    }
  }
  entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { app: "huckleberry", babyName: "", entries, unread };
}
