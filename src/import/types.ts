/**
 * What an export from another app means, with no Babia tool names in it. A reader
 * for each app makes these, and `map.ts` turns them into `log_entries` entries.
 * Every field but `source` is a part of the idempotency key (`sourceHash`), so a
 * new or changed field makes a second import of old files save everything again.
 *
 * Times are ISO-8601 with the UTC offset of the zone the parent recorded in
 * (BabyTime files carry no offset, so the zone is an input, never a guess).
 */

export type AmountUnit = "oz" | "ml";

export interface Amount {
  amount: number;
  unit: AmountUnit;
}

export interface SourceRef {
  /** Export file the entry came from, e.g. activity_Mina_202609.txt. */
  file: string;
  /** 1-based line where the entry's block starts. */
  line: number;
  /**
   * The time came twice that night, because the clocks went back, and the
   * export does not say which one it was. The entry has the first.
   */
  twoMoments?: true;
  /** The export has a length that this kind of entry cannot take. */
  hadLength?: true;
}

interface Base {
  /**
   * The other app's own id for the record, when the export has one. It is part
   * of the idempotency key, so two records that say the same stay two.
   */
  id?: string;
  at: string;
  /** When the export gives a range. A sleep with no end was never stopped. */
  endedAt?: string;
  /** The parent's own words, exactly as recorded. */
  memo?: string;
  /** File name of a photo in the export. Babia entries hold no photos. */
  photo?: string;
  source: SourceRef;
}

export type BreastSide = "left" | "right" | "both" | "left then right" | "right then left";

export type NeutralEntry =
  | (Base & {
      kind: "bottle";
      /** "unknown" when the parent did not say. */
      milk: "formula" | "breast milk" | "mixed" | "unknown";
      /** Absent when the parent logged the bottle with no amount. */
      amount?: number;
      unit?: AmountUnit;
      /** The formula's name, when the export gives one. */
      label?: string;
      /** What a mixed bottle was made of, for its note. */
      parts?: { breastMilk?: Amount; formula?: Amount };
    })
  | (Base & {
      kind: "breastfeeding";
      durationMin?: number;
      side?: BreastSide;
      leftMin?: number;
      rightMin?: number;
      /** The side it began on, if the export says nothing else. */
      firstSide?: "left" | "right";
      /** The side it ended on, if `side` does not say it. */
      lastSide?: "left" | "right";
    })
  | (Base & {
      kind: "diaper";
      diaperKind: "wet" | "dirty" | "both";
      /** BabyTime's color code for a poop, six hex digits in upper case. */
      stoolColor?: string;
      /** What else the export says about it, a line each. */
      details?: string[];
    })
  | (Base & {
      kind: "sleep";
      /** Absent when the export does not tell a nap from a night. */
      night?: boolean;
      /** What else the export says about it, a line each. */
      details?: string[];
    })
  | (Base & { kind: "bath"; durationMin?: number })
  | (Base & {
      kind: "note";
      /** The export's own name for the record, for a custom type or an activity. */
      title?: string;
      /** A general note, unless it is about the baby's health. */
      about?: "health";
      durationMin?: number;
    })
  | (Base & {
      kind: "pumping";
      durationMin?: number;
      total?: { amount: number; unit: AmountUnit };
      left?: { amount: number; unit: AmountUnit };
      right?: { amount: number; unit: AmountUnit };
    })
  | (Base & {
      kind: "medicine";
      medicine: string;
      dose?: number;
      doseUnit?: "ml" | "drop" | "tsp" | "oz" | "pill" | "mg";
    })
  | (Base & {
      kind: "weight";
      weight: number;
      weightUnit: "lb" | "kg";
      /** Height and head size, measured with it. */
      sizes?: string;
    })
  | (Base & { kind: "baby-food"; food: string; amountText?: string });

/** The app an export came from. Part of each idempotency key. */
export type SourceApp = "babytime" | "nara" | "huckleberry";

/**
 * A row that a reader does not know. It is left out, and the parent hears of it.
 * People copy this into public reports, so it never has the name of the file or
 * the parent's words.
 */
export interface UnreadRow {
  line: number;
  /** The app's own name for the kind of record, or "other" if it can be the parent's word. */
  type: string;
  problem: string;
}

/** Rows of an export that a reader does not know, together if they have the same problem. */
export interface Unread {
  count: number;
  entries: { type: string; problem: string; lines: number[] }[];
}

export interface ParsedExport {
  app: SourceApp;
  /** Baby name from the file or its name, "" if neither has it. The importer still asks which Babia baby. */
  babyName: string;
  entries: NeutralEntry[];
  /** Only from a reader that goes on after a row it does not know. The others stop. */
  unread?: UnreadRow[];
}
