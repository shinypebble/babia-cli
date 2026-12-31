/**
 * Neutral entries to `log_entries` entries. Pure: no files, no network.
 *
 * One record becomes one Babia entry, plus a note when the record says more
 * than that entry can hold (a memo on a bottle, a diaper, or a sleep, and a
 * poop's color). What Babia can't store as its own type becomes a note, so
 * nothing the parent recorded is dropped without a word.
 *
 * A name goes in as the export has it (`new_name`). Without that, Babia would
 * refuse a whole call because a name is close to one the family uses.
 *
 * Each entry has an idempotency key made from its source record. A second run
 * sends the same keys, and Babia answers "already saved". The same key with
 * other words is refused, so do not change a text below between two runs for
 * one family.
 */

import { createHash } from "node:crypto";
import type { Amount, NeutralEntry, SourceApp } from "./types.ts";

export type NoteKind = "general" | "bath" | "poop" | "pee" | "feeding" | "sleep" | "health";

/** One entry of a `log_entries` call, without its baby and key. */
export type BatchEntry =
  | {
      type: "bottle";
      at: string;
      amount: number;
      unit: "oz" | "ml";
      label: string;
      new_name: true;
    }
  | { type: "diaper"; at: string; kind: "wet" | "dirty" | "both" }
  | { type: "nap"; at: string; ended_at: string }
  | {
      type: "meds";
      at: string;
      medicine: string;
      dose?: number;
      unit?: string;
      new_name: true;
    }
  | ({ type: "weight"; at: string } & ({ pounds: number } | { kilograms: number }))
  | {
      type: "nursing";
      at: string;
      left_minutes?: number;
      right_minutes?: number;
      last_side?: "left" | "right";
      text?: string;
    }
  | { type: "note"; at: string; note_kind: NoteKind; text?: string };

export interface ImportItem {
  /** `<source app>:<hash of the source record and the baby>:<role, or "nursing">`. */
  key: string;
  /** "main" is the record itself; "extra" is the note beside it. */
  role: "main" | "extra";
  source: NeutralEntry;
  entry: BatchEntry;
  /** The entry that the import tool before this one made from the same record. */
  older?: BatchEntry;
}

export interface MapOptions {
  /** The app the records came from. */
  app: SourceApp;
  /** The Babia baby's id. Part of each key, so twins never share one. */
  babyId: string;
  /** What to call formula with no name. "Formula" if left out: Babia would fill in a brand. */
  formulaLabel?: string;
}

export interface Mapped {
  items: ImportItem[];
  unsupported: { source: NeutralEntry; reason: string }[];
}

/** The bottle sizes that Babia takes. It has no bottle under or over them. */
export const BOTTLE_LIMITS = { oz: { min: 0.5, max: 20 }, ml: { min: 10, max: 590 } } as const;

/** BabyTime's poop colors, by code. Any other code goes in as it is. */
const STOOL_COLORS: Record<string, string> = {
  D29335: "mustard yellow",
  "6C7A1B": "olive green",
};

/** A hash of what the record says, not of where in the files it was. */
export function sourceHash(source: NeutralEntry, babyId: string): string {
  const { source: _where, ...record } = source;
  const sorted = Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash("sha256")
    .update(JSON.stringify([babyId, sorted]))
    .digest("hex")
    .slice(0, 32);
}

const lines = (...parts: (string | undefined)[]) => parts.filter(Boolean).join("\n");

/** Whole minutes of the record: as BabyTime wrote them, or from its range. */
function minutesOf(source: NeutralEntry): number | undefined {
  if ("durationMin" in source && source.durationMin !== undefined) return source.durationMin;
  if (source.endedAt === undefined) return undefined;
  return Math.round((Date.parse(source.endedAt) - Date.parse(source.at)) / 60_000);
}

/** "Breastfed 15 min (left 8, right 7)", "Breastfed 20 min (left)", "Breastfed". */
function breastfeedingText(
  source: Extract<NeutralEntry, { kind: "breastfeeding" }>,
  asBefore = false,
): string {
  const { leftMin, rightMin, firstSide } = source;
  // The older tool took the first side for the only one.
  const side = source.side ?? (asBefore ? firstSide : undefined);
  // The older tool did not look at the minutes of the other side.
  const wrong = !asBefore && Boolean(side === "left" ? rightMin : side === "right" && leftMin);
  const single = (side === "left" || side === "right") && !wrong;
  // Minutes of one side are no total of two. The older tool wrote them as one.
  const known = asBefore || single || (leftMin !== undefined && rightMin !== undefined);
  const timed = leftMin !== undefined || rightMin !== undefined;
  const sum = timed && known ? (leftMin ?? 0) + (rightMin ?? 0) : undefined;
  const minutes = minutesOf(source) ?? sum;
  const detail: string[] = [];
  if (single) detail.push(side);
  else {
    if (side && (wrong || side.includes("then"))) detail.push(wrong ? `marked ${side}` : side);
    if (firstSide) detail.push(`began ${firstSide}`);
    if (side === "both" && (!timed || !known)) detail.push("both sides");
    if (leftMin !== undefined) detail.push(`left ${leftMin}`);
    if (rightMin !== undefined) detail.push(`right ${rightMin}`);
  }
  return (
    (minutes === undefined ? "Breastfed" : `Breastfed ${minutes} min`) +
    (detail.length ? ` (${detail.join(", ")})` : "")
  );
}

/** The longest time on one side that Babia takes. */
const MAX_SIDE_MINUTES = 240;

type Nursing = Extract<BatchEntry, { type: "nursing" }>;

/**
 * The feed as Babia's own entry, or undefined if that would need a guess. An
 * export can give one total for two sides, or time one of the two. Nobody can
 * say what each side had, so such a record stays a note with its own words.
 */
function nursingOf(
  source: Extract<NeutralEntry, { kind: "breastfeeding" }>,
): Omit<Nursing, "at"> | undefined {
  const { side } = source;
  const total = minutesOf(source);
  let { leftMin: left, rightMin: right } = source;
  const last = side === "left" || side === "right" ? side : undefined;
  if (last) {
    if (last === "left" ? right : left) return undefined;
    // The whole feed was on the one side that the record names.
    if (last === "left") left ??= total;
    else right ??= total;
    if (left === undefined && right === undefined) return { type: "nursing", last_side: last };
  } else if (left === undefined || right === undefined) {
    const [only] = [left, right].filter((minutes) => minutes !== undefined);
    if (side || only === undefined || (total !== undefined && Math.abs(total - only) > 1))
      return undefined;
  }
  const nursed = (left ?? 0) + (right ?? 0);
  if (Math.max(left ?? 0, right ?? 0) > MAX_SIDE_MINUTES) return undefined;
  return {
    type: "nursing",
    ...(left === undefined ? {} : { left_minutes: left }),
    ...(right === undefined ? {} : { right_minutes: right }),
    ...(side === "left then right" ? { last_side: "right" as const } : {}),
    ...(side === "right then left" ? { last_side: "left" as const } : {}),
    ...(source.lastSide ? { last_side: source.lastSide } : {}),
    // With no minutes, Babia cannot tell the side by itself.
    ...(last && nursed === 0 ? { last_side: last } : {}),
    // Each side is rounded, so a minute more or less is no pause.
    ...(total !== undefined && Math.abs(total - nursed) > 1
      ? { text: `${total} min in total` }
      : {}),
  };
}

function stoolText(source: NeutralEntry): string | undefined {
  const code = source.kind === "diaper" ? source.stoolColor : undefined;
  return code && `Poop color: ${STOOL_COLORS[code] ?? `#${code}`}`;
}

const amountText = ({ amount, unit }: Amount) => `${amount} ${unit}`;

/** "Breast milk 60 ml, Similac 30 ml": what a bottle that stays mixed was made of. */
function mixText({ parts, label }: Extract<NeutralEntry, { kind: "bottle" }>): string | undefined {
  if (!parts) return undefined;
  const part = (name: string, amount?: Amount) =>
    `${name} ${amount ? amountText(amount) : "with no amount recorded"}`;
  return `${part("Breast milk", parts.breastMilk)}, ${part(label ?? "formula", parts.formula)}`;
}

const MILK_NAMES = {
  formula: "Formula",
  "breast milk": "Breast milk",
  mixed: "Breast milk + formula",
  unknown: "Milk",
} as const;

/** The note that the older tool made of a breastfeeding. */
function older(source: Extract<NeutralEntry, { kind: "breastfeeding" }>): BatchEntry {
  const text = lines(breastfeedingText(source, true), source.memo);
  return { type: "note", at: source.at, note_kind: "feeding", text };
}

/** The Babia entries one record becomes, the record's own first; or why it can't. */
function entriesFor(source: NeutralEntry, options: MapOptions): BatchEntry[] | string {
  const { at, memo } = source;
  const note = (note_kind: NoteKind, text: string): BatchEntry => ({
    type: "note",
    at,
    note_kind,
    ...(text ? { text } : {}),
  });
  const withExtra = (main: BatchEntry, kind: NoteKind, text: string) =>
    text ? [main, note(kind, text)] : [main];

  switch (source.kind) {
    case "bottle": {
      const { amount, unit = "ml", milk } = source;
      // The label names the formula, which is only a part of a mixed bottle.
      const own = milk === "mixed" ? undefined : source.label;
      const name = own ?? MILK_NAMES[milk];
      const words = lines(mixText(source), memo);
      if (amount === undefined)
        return [note("feeding", lines(`${name} bottle, no amount recorded`, words))];
      if (amount < BOTTLE_LIMITS[unit].min || amount > BOTTLE_LIMITS[unit].max)
        return [note("feeding", lines(`${name} bottle, ${amount} ${unit}`, words))];
      const label = own ?? (milk === "formula" ? options.formulaLabel : undefined) ?? name;
      return withExtra(
        { type: "bottle", at, amount, unit, label, new_name: true },
        "feeding",
        words,
      );
    }
    case "diaper": {
      const color = stoolText(source);
      return withExtra(
        { type: "diaper", at, kind: source.diaperKind },
        source.diaperKind === "wet" ? "pee" : "poop",
        lines(color, ...(source.details ?? []), memo),
      );
    }
    case "sleep":
      if (source.endedAt === undefined)
        return [
          note(
            "sleep",
            lines(
              `${source.night === undefined ? "Sleep" : source.night ? "Night sleep" : "Nap"} started, no end time recorded`,
              ...(source.details ?? []),
              memo,
            ),
          ),
        ];
      return withExtra(
        { type: "nap", at, ended_at: source.endedAt },
        "sleep",
        lines(...(source.details ?? []), memo),
      );
    case "breastfeeding": {
      const nursing = nursingOf(source);
      if (!nursing) return [note("feeding", lines(breastfeedingText(source), memo))];
      const text = lines(nursing.text, memo);
      return [{ ...nursing, at, ...(text ? { text } : {}) }];
    }
    case "bath": {
      // A bath needs no text in Babia.
      const minutes = minutesOf(source);
      return [
        note("bath", lines(minutes === undefined ? undefined : `Bath, ${minutes} min`, memo)),
      ];
    }
    case "note": {
      const minutes = minutesOf(source);
      const head =
        source.title && (minutes === undefined ? source.title : `${source.title} (${minutes} min)`);
      return [
        note(source.about ?? "general", head && memo ? `${head}: ${memo}` : (head ?? memo ?? "")),
      ];
    }
    case "medicine":
      // Babia would give it today's usual dose.
      if (source.dose === undefined || source.doseUnit === undefined) {
        const dose =
          source.dose === undefined ? "no dose recorded" : `${source.dose}, unit not recorded`;
        return [note("health", lines(`${source.medicine}, ${dose}`, memo))];
      }
      // Babia takes no dose of 0.
      if (source.dose === 0)
        return [note("health", lines(`${source.medicine}, 0 ${source.doseUnit}`, memo))];
      return withExtra(
        {
          type: "meds",
          at,
          medicine: source.medicine,
          new_name: true,
          dose: source.dose,
          unit: source.doseUnit,
        },
        "general",
        memo ?? "",
      );
    case "weight":
      return withExtra(
        {
          type: "weight",
          at,
          ...(source.weightUnit === "lb"
            ? { pounds: source.weight }
            : { kilograms: source.weight }),
        },
        source.sizes ? "health" : "general",
        lines(source.sizes, memo),
      );
    case "pumping":
      return "Babia has no entry for pumping";
    case "baby-food":
      // One line of free text, and not a name that Babia's food list knows.
      return [
        note(
          "feeding",
          lines(["Baby food", source.food, source.amountText].filter(Boolean).join(", "), memo),
        ),
      ];
  }
}

export function mapEntries(sources: NeutralEntry[], options: MapOptions): Mapped {
  const mapped: Mapped = { items: [], unsupported: [] };
  for (const source of sources) {
    const entries = entriesFor(source, options);
    if (typeof entries === "string") {
      mapped.unsupported.push({ source, reason: entries });
      continue;
    }
    const hash = sourceHash(source, options.babyId);
    for (const [i, entry] of entries.entries()) {
      const role = i === 0 ? "main" : "extra";
      // Babia refuses a key that comes back with another entry, and the older
      // tool used `main` for the note of this record.
      const nursing = entry.type === "nursing" && source.kind === "breastfeeding";
      mapped.items.push({
        key: `${options.app}:${hash}:${nursing ? "nursing" : role}`,
        role,
        source,
        entry,
        ...(source.kind === "breastfeeding" ? { older: older(source) } : {}),
      });
    }
  }
  return mapped;
}
