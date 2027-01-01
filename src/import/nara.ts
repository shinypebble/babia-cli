/**
 * Strict parser for the CSV export of the Nara baby tracker.
 *
 * One file holds everything: a header row, then one row for each record. The
 * first columns belong to every record. The others name their record type in
 * brackets, for example `[Bottle Feed] Formula Volume`. The layout comes from
 * the exports of December 2026.
 *
 * Each time comes twice: as the clock showed it, with its zone, and as epoch
 * milliseconds. The epoch value is the one that counts, and a row where the
 * two disagree stops the import.
 *
 * Strict on purpose, like `babytime.ts`: an unknown type, value, or filled column
 * is an error with its row's line, never a guess. An error names the column
 * and leaves the parent's words out.
 */

import { BOTTLE_LIMITS } from "./map.ts";
import { lookup, ParseError, TooLargeError } from "./parse-error.ts";
import { zoneKey } from "./timezone.ts";
import type { Amount, BreastSide, NeutralEntry, ParsedExport, SourceRef } from "./types.ts";

interface Row {
  /** 1-based line where the row starts. */
  line: number;
  cells: string[];
}

/** RFC 4180: quoted cells can hold commas, doubled quotes, and line breaks. */
export function parseCsv(file: string, text: string, maxRows = Number.POSITIVE_INFINITY): Row[] {
  const rows: Row[] = [];
  const source = text.replace(/^\uFEFF/, "");
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let wasQuoted = false;
  let line = 1;
  let start = 1;
  const endRow = () => {
    cells.push(cell);
    if (cells.length > 1 || cell !== "") rows.push({ line: start, cells });
    // The header is a row too.
    if (rows.length > maxRows + 1)
      throw new TooLargeError(`more than ${maxRows} rows`, file, start, "(row not shown)");
    cells = [];
    cell = "";
    wasQuoted = false;
  };
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!;
    if (c === "\n") line++;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (source[i + 1] === '"') cell += source[++i]!;
      else quoted = false;
    } else if (c === '"' && cell === "" && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
    } else if (c === ",") {
      cells.push(cell);
      cell = "";
      wasQuoted = false;
    } else if (c === "\n") {
      endRow();
      start = line;
    } else if (c === "\r" && source[i + 1] === "\n") {
      // The line break itself follows.
    } else if (c === '"' || wasQuoted) {
      throw new ParseError("a quote in the wrong place", file, line, "(row not shown)");
    } else cell += c;
  }
  if (quoted) throw new ParseError("a quoted cell never ends", file, start, "(row not shown)");
  if (cell !== "" || cells.length > 0) endRow();
  return rows;
}

const START = "Start Date/time";
const EPOCH = "Start Date/time (Epoch)";
/** Columns that any record can fill. Who logged it does not move. */
const COMMON = new Set([
  "Type",
  "Profile Name",
  START,
  EPOCH,
  "Created By Caregiver",
  "Last Updated By Caregiver",
  "Note",
  "Photo",
  "Time Zone",
  "_familyKey",
  "_profileKey",
  "_activityKey",
]);
const NEEDED = ["Type", "Profile Name", START, EPOCH, "Time Zone", "_profileKey", "_activityKey"];

const DIAPER_KINDS: Record<string, "wet" | "dirty" | "both"> = {
  Wet: "wet",
  Dirty: "dirty",
  "Dirty Wet": "both",
};

const clocks = new Map<string, Intl.DateTimeFormat>();

/** "2026-10-01 07:30:05": the clock in the zone at that moment, as Nara writes it. */
function clockAt(ms: number, timeZone: string): string {
  const zone = zoneKey(timeZone);
  let clock = clocks.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    clocks.set(zone, clock);
  }
  const p = Object.fromEntries(clock.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/** "GREEN YELLOW" -> "green yellow". */
const words = (value: string) => value.toLowerCase().replaceAll("_", " ");

class Record_ {
  private readonly used = new Set<string>();
  readonly type: string;

  constructor(
    private readonly file: string,
    readonly line: number,
    /** The place of each column, one map for the whole file. */
    private readonly places: Map<string, number>,
    private readonly cells: string[],
  ) {
    this.type = this.cell("Type") ?? "";
  }

  fail(message: string): never {
    throw new ParseError(message, this.file, this.line, `Type: ${this.type}`);
  }

  private cell(column: string): string | undefined {
    const place = this.places.get(column);
    return place === undefined ? undefined : this.cells[place];
  }

  /** A cell, or undefined when it is empty. */
  get(column: string): string | undefined {
    this.used.add(column);
    return this.cell(column)?.trim() || undefined;
  }

  /** A column of this record's own type. */
  own(column: string): string | undefined {
    return this.get(`[${this.type}] ${column}`);
  }

  number(column: string): number | undefined {
    const value = this.own(column);
    if (value === undefined) return undefined;
    if (!/^\d+(?:\.\d+)?$/.test(value)) this.fail(`cannot read the number in "${column}"`);
    return Number(value);
  }

  /** Whole minutes of a length in seconds, one at least. */
  minutes(column: string): number | undefined {
    const seconds = this.number(column);
    return seconds ? Math.max(1, Math.round(seconds / 60)) : undefined;
  }

  /** The unit of `column`. An unknown one fails, also beside an empty number. */
  unit<U extends string>(column: string, units: Record<string, U>): U | undefined {
    const value = this.own(`${column} Unit`);
    if (value === undefined) return undefined;
    if (!Object.hasOwn(units, value)) this.fail(`cannot read the unit of "${column}"`);
    return units[value];
  }

  /** `column` with its unit in `column Unit`. An amount of 0 is an amount. */
  volume(column: string): Amount | undefined {
    const amount = this.number(column);
    const unit = this.unit(column, { ML: "ml", FLOZ: "oz" } as const);
    if (amount === undefined) return undefined;
    if (!unit) this.fail(`cannot read the unit of "${column}"`);
    return { amount, unit };
  }

  /** A time as the epoch gives it, once it agrees with the clock beside it. */
  time(clockColumn: string, epochColumn: string): number | undefined {
    const clock = this.get(clockColumn);
    const epoch = this.get(epochColumn);
    if (clock === undefined && epoch === undefined) return undefined;
    const zone = this.get("Time Zone");
    if (!zone) this.fail('no "Time Zone"');
    if (!epoch || !/^\d{12,13}$/.test(epoch)) this.fail(`cannot read "${epochColumn}"`);
    const ms = Number(epoch);
    let shown: string;
    try {
      shown = clockAt(ms, zone);
    } catch {
      this.fail("unknown time zone");
    }
    if (shown !== clock) this.fail(`"${clockColumn}" and its epoch are two different times`);
    return Math.floor(ms / 1000) * 1000;
  }

  /** A filled column that nothing read is one that this parser does not know. */
  finish(): void {
    for (const [column, place] of this.places)
      if (this.cells[place]?.trim() && !this.used.has(column) && !COMMON.has(column))
        this.fail(`"${column}" is filled, and the parser does not read it`);
  }
}

const OZ_IN_ML = 29.5735;
const inMl = ({ amount, unit }: Amount) => (unit === "ml" ? amount : amount * OZ_IN_ML);

/** One bottle's whole amount: in the unit of its parts, or in ml when they differ. */
function totalOf(a: Amount, b: Amount): Amount {
  return a.unit === b.unit
    ? { amount: Number((a.amount + b.amount).toFixed(2)), unit: a.unit }
    : { amount: Math.round(inMl(a) + inMl(b)), unit: "ml" };
}

/** The longest name of a milk or a medicine that Babia takes (`log_entries`). */
const MAX_NAME = 80;
/** The largest dose that it takes. It keeps two decimals. */
const MAX_DOSE = 1000;

/** Ends the id of the bottle that a combo feed held. */
const COMBO_BOTTLE = ":bottle";

type Bottle = Extract<NeutralEntry, { kind: "bottle" }>;

function bottleOf(record: Record_): Omit<Bottle, "at" | "id" | "source"> {
  const type = record.own("Type");
  const breastMilk = record.volume("Breast Milk Volume");
  const formula = record.volume("Formula Volume");
  const plain = record.volume("Volume");
  const name = record.own("Formula Name");
  const label = name ? { label: name } : {};
  if (plain && (breastMilk || formula)) record.fail("a volume beside a milk's own volume");
  switch (type) {
    case "Breast Milk":
      if (formula || name) record.fail("breast milk with formula");
      return { kind: "bottle", milk: "breast milk", ...(breastMilk ?? plain) };
    case "Formula":
      if (breastMilk) record.fail("formula with breast milk");
      // Only here: `splitMixed` leaves a mixed bottle with such a name whole.
      if (name && name.length > MAX_NAME) record.fail("the formula's name is too long for Babia");
      return { kind: "bottle", milk: "formula", ...(formula ?? plain), ...label };
    case "Breast Milk Formula": {
      // With one amount missing, the known one counts, and the note says so: a
      // bottle left out would take more from the day's total.
      const total =
        breastMilk && formula ? totalOf(breastMilk, formula) : (breastMilk ?? formula ?? plain);
      return {
        kind: "bottle",
        milk: "mixed",
        ...total,
        parts: { ...(breastMilk ? { breastMilk } : {}), ...(formula ? { formula } : {}) },
        ...label,
      };
    }
    case undefined:
      if (breastMilk || formula || name) record.fail("a milk's volume and no milk type");
      return { kind: "bottle", milk: "unknown", ...plain };
    default:
      return record.fail("unknown bottle type");
  }
}

function breastOf(record: Record_) {
  const side = (column: string): "left" | "right" | undefined => {
    // ".nonTimer" says that the parent typed the time in.
    const value = record.own(column)?.replace(/\.nonTimer$/, "");
    if (value !== undefined && value !== "LEFT" && value !== "RIGHT")
      record.fail(`cannot read the side in "${column}"`);
    return value && (value === "LEFT" ? "left" : "right");
  };
  const begin = side("Begin Side");
  const end = side("End Side");
  const leftMin = record.minutes("Left Duration (Seconds)");
  const rightMin = record.minutes("Right Duration (Seconds)");
  // From the seconds, because each side is rounded.
  const seconds =
    (record.number("Left Duration (Seconds)") ?? 0) +
    (record.number("Right Duration (Seconds)") ?? 0);
  let sides: BreastSide | undefined;
  if (leftMin && !rightMin) sides = "left";
  else if (rightMin && !leftMin) sides = "right";
  else if (begin && end && begin !== end)
    sides = begin === "left" ? "left then right" : "right then left";
  else if (!leftMin) sides = end;
  return {
    kind: "breastfeeding" as const,
    ...(seconds ? { durationMin: Math.max(1, Math.round(seconds / 60)) } : {}),
    ...(sides ? { side: sides } : {}),
    ...(leftMin ? { leftMin } : {}),
    ...(rightMin ? { rightMin } : {}),
    ...(begin && !end && !leftMin && !rightMin ? { firstSide: begin } : {}),
    // Left, right, and left again is no order of two sides. A side with no time
    // can also be the last one.
    ...(end && (!sides || ((sides === "left" || sides === "right") && sides !== end))
      ? { lastSide: end }
      : {}),
  };
}

/** "Height 24 in", from a number and its unit as Nara has them. */
function measure(record: Record_, column: string): string | undefined {
  const value = record.number(column);
  const unit = record.unit(column, { IN: "in", CM: "cm" });
  if (value === undefined) return undefined;
  if (!unit) record.fail(`cannot read the unit of "${column}"`);
  return `${column} ${value} ${unit}`;
}

const MEDICINE_UNITS: Record<string, "ml" | "oz" | "tsp" | "mg"> = {
  ML: "ml",
  OZ: "oz",
  TSP: "tsp",
  MG: "mg",
};

function entriesOf(record: Record_, source: SourceRef): NeutralEntry[] {
  const start = record.time(START, EPOCH);
  if (start === undefined) return record.fail("the record has no time");
  const id = record.get("_activityKey");
  if (!id) return record.fail('no "_activityKey"');
  const memo = record.get("Note");
  const photo = record.get("Photo");
  const base = {
    id,
    at: new Date(start).toISOString(),
    ...(memo ? { memo } : {}),
    ...(photo ? { photo } : {}),
    source,
  };
  const ended = () => {
    const end = record.time(
      `[${record.type}] End Date/time`,
      `[${record.type}] End Date/time (Epoch)`,
    );
    const seconds = record.number("Duration (Seconds)");
    if (end === undefined) return seconds ? record.fail("a length and no end") : {};
    if (end < start - 60_000) record.fail("the end is before the start");
    if (seconds !== undefined && Math.abs(Math.max(0, end - start) / 1000 - seconds) > 2)
      record.fail("the length and the end disagree");
    // Stopped as it began: a time, and no length.
    return end <= start ? {} : { endedAt: new Date(end).toISOString() };
  };

  switch (record.type) {
    case "Bottle Feed":
      return [{ ...base, ...bottleOf(record) }];
    case "Breastfeed":
      return [{ ...base, ...breastOf(record) }];
    case "Combo Feed": {
      // One record, two feeds. Its note goes with the bottle.
      const { memo: _memo, photo: _photo, ...bare } = base;
      return [
        { ...bare, id: `${id}:breast`, ...breastOf(record) },
        { ...base, id: `${id}${COMBO_BOTTLE}`, ...bottleOf(record) },
      ];
    }
    case "Diaper": {
      const type = record.own("Type");
      const diaperKind = lookup(DIAPER_KINDS, type);
      if (!diaperKind) return record.fail("unknown diaper type");
      const [color, texture, detail] = [
        record.own("Dirty Color"),
        record.own("Dirty Texture"),
        record.own("Detail"),
      ];
      const details = [
        color && `Poop color: ${words(color)}`,
        texture && `Poop texture: ${words(texture)}`,
        detail,
      ].filter((line) => line !== undefined);
      return [{ ...base, kind: "diaper", diaperKind, ...(details.length ? { details } : {}) }];
    }
    case "Sleep":
      return [{ ...base, kind: "sleep", night: false, ...ended() }];
    case "Pump": {
      const [left, right, total] = [
        record.volume("Left Volume"),
        record.volume("Right Volume"),
        record.volume("Total Volume"),
      ];
      return [
        {
          ...base,
          kind: "pumping",
          ...ended(),
          ...(left ? { left } : {}),
          ...(right ? { right } : {}),
          ...(total ? { total } : {}),
        },
      ];
    }
    case "Routine": {
      const title = record.own("Routine");
      if (!title) return record.fail("no routine name");
      return [title === "Bath" ? { ...base, kind: "bath" } : { ...base, kind: "note", title }];
    }
    case "Medical": {
      const text = record.own("Medication");
      if (!text) return record.fail("no medicine name");
      if (text.includes("\n")) return record.fail("more than one medicine in a record");
      // "Name, 2.5 (ML)": the dose is part of the name's cell.
      const dosed = /^(.+), (\d+(?:\.\d+)?) \(([^()]+)\)$/.exec(text);
      if (!dosed) return [{ ...base, kind: "medicine", medicine: text }];
      const doseUnit = lookup(MEDICINE_UNITS, dosed[3]);
      if (!doseUnit) return record.fail("unknown dose unit");
      const dose = Number(dosed[2]);
      // Babia would refuse these, and that would stop an import half way.
      if (dosed[1]!.length > MAX_NAME)
        return record.fail("the medicine's name is too long for Babia");
      if (dose > MAX_DOSE || (dose > 0 && dose < 0.005))
        return record.fail("no dose that Babia takes");
      return [{ ...base, kind: "medicine", medicine: dosed[1]!, dose, doseUnit }];
    }
    case "Vaccine": {
      const names = record.own("Vaccine");
      if (!names) return record.fail("no vaccine name");
      const list = names
        .split("\n")
        .map((name) => name.trim())
        .filter(Boolean);
      const title = `${list.length > 1 ? "Vaccines" : "Vaccine"}: ${list.join(", ")}`;
      return [{ ...base, kind: "note", about: "health", title }];
    }
    case "Baby First": {
      const first = record.own("Baby First");
      if (!first) return record.fail("no name for the first");
      return [{ ...base, kind: "note", title: `Baby first: ${first}` }];
    }
    case "Growth": {
      const sizes = [measure(record, "Height"), measure(record, "Head Size")].filter(
        (line) => line !== undefined,
      );
      const weight = record.number("Weight");
      const unit = record.unit("Weight", { LB: "lb", KG: "kg" } as const);
      if (weight === undefined) {
        if (sizes.length === 0) return record.fail("nothing was measured");
        return [{ ...base, kind: "note", about: "health", title: sizes.join(", ") }];
      }
      if (!unit) return record.fail('cannot read the unit of "Weight"');
      // Babia refuses any other weight, and that would stop an import half way.
      const kilograms = unit === "lb" ? weight * 0.45359237 : weight;
      if (kilograms < 0.3 || kilograms > 30) return record.fail("no weight that Babia takes");
      return [
        {
          ...base,
          kind: "weight",
          weight,
          weightUnit: unit,
          ...(sizes.length ? { sizes: sizes.join(", ") } : {}),
        },
      ];
    }
    default:
      return record.fail("unknown type");
  }
}

export function parseNaraText(file: string, text: string, maxRows?: number): ParsedExport {
  const [header, ...rows] = parseCsv(file, text, maxRows);
  const columns = header?.cells ?? [];
  for (const column of NEEDED)
    if (!columns.includes(column))
      throw new ParseError(`not a Nara export: no "${column}" column`, file, 1, "(header)");
  if (new Set(columns).size !== columns.length)
    throw new ParseError("the header names a column twice", file, 1, "(header)");

  const places = new Map(columns.map((column, i) => [column, i]));
  const entries: NeutralEntry[] = [];
  const ids = new Set<string>();
  /** The baby's key, with the name on the newest record: a parent can rename a baby. */
  let baby: { key: string; name: string; at: number } | undefined;
  for (const { line, cells } of rows) {
    const record = new Record_(file, line, places, cells);
    // The profile row leaves out its last, empty cell. It holds no entry.
    if (record.type === "Profile") continue;
    if (cells.length !== columns.length)
      record.fail(`${cells.length} cells in a table of ${columns.length} columns`);
    const found = entriesOf(record, { file, line });
    record.finish();
    for (const { id } of found) {
      if (ids.has(id!)) record.fail("two records have the same key");
      ids.add(id!);
    }
    entries.push(...found);
    const key = record.get("_profileKey");
    // Pumping belongs to the parent, so its rows name no baby.
    if (!key && record.type === "Pump") continue;
    if (!key) return record.fail('no "_profileKey"');
    if (baby && baby.key !== key)
      record.fail("the file holds more than one baby: an import takes one at a time");
    const at = Date.parse(found[0]!.at);
    if (!baby || at >= baby.at) baby = { key, name: record.get("Profile Name") ?? "", at };
  }
  entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { app: "nara", babyName: baby?.name.normalize("NFC") ?? "", entries };
}

/**
 * Bottles and diapers that two carers, or a double tap, logged twice: the same
 * thing in the same minute. One stays, the one with a note if only one has
 * any. Two that say different things both stay.
 */
export function dropRepeats(entries: NeutralEntry[]): NeutralEntry[] {
  const kept: NeutralEntry[] = [];
  /** Places in `kept` of the bottles, or the diapers, of one minute. */
  const places = new Map<string, number[]>();
  for (const entry of entries) {
    // A combo feed's bottle belongs with its breastfeeding, so both stay.
    if ((entry.kind !== "bottle" && entry.kind !== "diaper") || entry.id?.endsWith(COMBO_BOTTLE)) {
      kept.push(entry);
      continue;
    }
    const minute = `${entry.kind} ${Math.floor(Date.parse(entry.at) / 60_000)}`;
    const near = places.get(minute) ?? [];
    places.set(minute, near);
    const equal = near.filter((at) => isRepeat(entry, kept[at]!));
    const said = ownWords(entry);
    if (equal.length > 0 && (said === "" || equal.some((at) => ownWords(kept[at]!) === said)))
      continue;
    const silent = equal.find((at) => ownWords(kept[at]!) === "");
    if (silent !== undefined) kept[silent] = entry;
    else near.push(kept.push(entry) - 1);
  }
  // One with a note can be later than the one whose place it took.
  return kept.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/**
 * A bottle of breast milk and formula as two bottles, so each milk counts as
 * itself. The first takes the note. A bottle stays one
 * when an amount is missing or is not one that Babia takes, or when the
 * formula's name is too long for a bottle. Repeats go first: `dropRepeats`
 * compares whole bottles.
 */
export function splitMixed(entries: NeutralEntry[]): NeutralEntry[] {
  const takes = ({ amount, unit }: Amount) =>
    amount >= BOTTLE_LIMITS[unit].min && amount <= BOTTLE_LIMITS[unit].max;
  return entries.flatMap((entry): NeutralEntry[] => {
    if (entry.kind !== "bottle" || entry.milk !== "mixed") return [entry];
    const { breastMilk, formula } = entry.parts ?? {};
    if (!breastMilk || !formula || !takes(breastMilk) || !takes(formula)) return [entry];
    if (entry.label && entry.label.length > MAX_NAME) return [entry];
    const { parts: _parts, label, memo, photo, ...base } = entry;
    return [
      {
        ...base,
        id: `${entry.id}:breast-milk`,
        milk: "breast milk",
        ...breastMilk,
        ...(memo ? { memo } : {}),
        ...(photo ? { photo } : {}),
      },
      {
        ...base,
        id: `${entry.id}:formula`,
        milk: "formula",
        ...formula,
        ...(label ? { label } : {}),
      },
    ];
  });
}

const ownWords = (entry: NeutralEntry) =>
  [...(entry.kind === "diaper" ? (entry.details ?? []) : []), entry.memo ?? ""].join("\n").trim();

/** For two records of one minute. */
function isRepeat(a: NeutralEntry, b: NeutralEntry): boolean {
  if (a.kind === "diaper" && b.kind === "diaper")
    return a.diaperKind === b.diaperKind && a.stoolColor === b.stoolColor;
  if (a.kind !== "bottle" || b.kind !== "bottle") return false;
  // 4 oz and 120 ml are one bottle, logged by two people.
  const close = (x?: Partial<Amount>, y?: Partial<Amount>) =>
    x?.amount === undefined || y?.amount === undefined
      ? x?.amount === y?.amount
      : x.unit === y.unit
        ? x.amount === y.amount
        : Math.abs(inMl(x as Amount) - inMl(y as Amount)) <= 3;
  return (
    a.milk === b.milk &&
    a.label === b.label &&
    close(a, b) &&
    close(a.parts?.breastMilk, b.parts?.breastMilk) &&
    close(a.parts?.formula, b.parts?.formula)
  );
}
