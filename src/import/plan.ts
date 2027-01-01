/**
 * What an import does with each entry, from the export and from what Babia has.
 * Pure: no files, no network.
 *
 * An entry that is in Babia already, at the same minute, is skipped, so what a
 * parent logged by hand is not there twice.
 */
import type { BatchEntry, ImportItem } from "./map.ts";

/** The most entries that one call takes. */
export const MAX_BATCH = 20;

/** The fields that an import reads from an entry of Babia. */
export interface BabiaEntry {
  id: string;
  babyId: string;
  type: string;
  at: string;
  endedAt: string | null;
  amount: number | null;
  amountUnit: string | null;
  diaperKind: string | null;
  label: string | null;
  note: string | null;
  noteKind: string | null;
  doseAmount: number | null;
  doseUnit: string | null;
  /** On a weight with a number. */
  weightGrams?: number | null;
  /** On a nursing feed. */
  nursing?: {
    leftMinutes: number | null;
    rightMinutes: number | null;
    lastSide: string | null;
    running: boolean;
  };
}

export type PlanAction =
  | { action: "create"; item: ImportItem }
  | {
      action: "imported";
      item: ImportItem;
      existingId: string;
      /** What a parent did with it since. */
      since?: string;
    }
  | {
      action: "skip";
      item: ImportItem;
      existingId: string;
      /** How the entry in Babia is not the same as in the export. */
      differs?: string;
    };

export interface Plan {
  actions: PlanAction[];
  /** Entries in the time of the export that no record matches. */
  onlyInBabia: BabiaEntry[];
  /** New naps and feeds that Babia refuses, because one in progress is in their time. */
  blocked: { item: ImportItem; by: BabiaEntry }[];
}

const STORED_TYPE: Record<BatchEntry["type"], string> = {
  bottle: "feed",
  diaper: "diaper",
  nap: "sleep",
  meds: "meds",
  nursing: "nursing",
  // Babia keeps a weight as a note of the kind "weight".
  weight: "note",
  note: "note",
};

const minute = (iso: string) => Math.floor(Date.parse(iso) / 60_000);

const ML_PER_OZ = 29.5735;
const GRAMS_PER_LB = 453.59237;
/**
 * Only while a plan is made: it asks for the same names again and again, and a
 * key is slow to make. So a server keeps no names of a family.
 */
let nameKeys: Map<string, string> | undefined;
/** Babia takes names as one that differ only in case, in signs, or in a plural. */
function nameKey(name: string): string {
  const known = nameKeys?.get(name);
  if (known !== undefined) return known;
  const key = name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .map((word) => (word.length > 3 ? word.replace(/s$/, "") : word))
    .join(" ");
  nameKeys?.set(name, key);
  return key;
}
const same = (a: string | null, b: string) => a !== null && nameKey(a) === nameKey(b);

const words = (entry: BatchEntry) => ("text" in entry ? (entry.text ?? "") : "");
const sameWords = (entry: BatchEntry, existing: BabiaEntry) =>
  (existing.note ?? "").trim() === words(entry).trim();

/** The same event: its type and its minute, for a note its kind, for a medicine its name. */
function sameEvent(entry: BatchEntry, existing: BabiaEntry): boolean {
  return (
    existing.type === STORED_TYPE[entry.type] &&
    minute(existing.at) === minute(entry.at) &&
    (entry.type !== "note" || (existing.noteKind ?? "general") === entry.note_kind) &&
    (entry.type !== "weight" || existing.noteKind === "weight") &&
    (entry.type !== "meds" || same(existing.label, entry.medicine))
  );
}

/** Whether an older import made this entry from the same record, in another form. */
const isOlder = ({ older }: ImportItem, existing: BabiaEntry) =>
  older !== undefined && sameEvent(older, existing) && sameWords(older, existing);

/**
 * Whether Babia has the item. A note that is the parent's own words, a general
 * one, or one made from a bottle or a medicine is there only in the same words:
 * another note of that minute must not keep it out.
 */
function matches(item: ImportItem, existing: BabiaEntry): boolean {
  const { entry, role, source } = item;
  const ownWords =
    entry.type === "note" &&
    (role === "extra" ||
      source.memo !== undefined ||
      ["bottle", "medicine", "note", "baby-food"].includes(source.kind) ||
      entry.note_kind === "general");
  return (
    (sameEvent(entry, existing) && (!ownWords || sameWords(entry, existing))) ||
    isOlder(item, existing)
  );
}

type Nursing = Extract<BatchEntry, { type: "nursing" }>;
type BottleItem = ImportItem & { entry: Bottle };
const isBottle = (item: ImportItem): item is BottleItem => item.entry.type === "bottle";

/** The pairs of bottles that one record of two milks became. */
function splitBottles(items: ImportItem[]): [BottleItem, BottleItem][] {
  const bottles = items.filter(isBottle);
  return bottles.flatMap((one, i): [BottleItem, BottleItem][] => {
    const other = bottles[i + 1];
    return other && one.source.source === other.source.source ? [[one, other]] : [];
  });
}

type Bottle = Extract<BatchEntry, { type: "bottle" }>;

/** How far the two amounts are apart, in ml. */
function apart({ amount, unit }: Bottle, existing: BabiaEntry): number {
  const ml = (value: number, of: string | null) => (of === "oz" ? value * ML_PER_OZ : value);
  return existing.amount === null
    ? Infinity
    : Math.abs(ml(existing.amount, existing.amountUnit) - ml(amount, unit));
}

/**
 * The same bottle, also if two people wrote it down. Babia keeps ounces: a
 * whole milliliter comes back within half of one. Ounces show to a tenth (3 ml).
 */
const sameAmount = (entry: Bottle, existing: BabiaEntry) =>
  apart(entry, existing) <= (entry.unit === "ml" && existing.amountUnit === "ml" ? 0.5 : 3);

/** What Babia shows for exactly this amount: whole milliliters, or tenths of an ounce. */
const isAmountAsSent = (entry: Bottle, existing: BabiaEntry) =>
  apart(entry, existing) <= (existing.amountUnit === "ml" ? 0.5 : 0.05 * ML_PER_OZ) + 0.001;

/** Babia shows whole minutes. If only one side has minutes, Babia says that it was the last. */
const isNursingAsSent = (
  { left_minutes: left = 0, right_minutes: right = 0, last_side: last }: Nursing,
  { nursing }: BabiaEntry,
) =>
  nursing !== undefined &&
  !nursing.running &&
  Math.round(left) === (nursing.leftMinutes ?? 0) &&
  Math.round(right) === (nursing.rightMinutes ?? 0) &&
  (last ?? (left && !right ? "left" : right && !left ? "right" : null)) === nursing.lastSide;

/** What the log has otherwise than the export, for the parent to look at. */
function differences(entry: BatchEntry, existing: BabiaEntry): string[] {
  const out: string[] = [];
  const differ = (here: unknown, there: unknown) =>
    out.push(`${String(here)} in the export, ${String(there ?? "nothing")} in Babia`);
  switch (entry.type) {
    case "bottle":
      if (!sameAmount(entry, existing))
        differ(
          `${entry.amount} ${entry.unit}`,
          existing.amount === null ? null : `${existing.amount} ${existing.amountUnit}`,
        );
      if (!same(existing.label, entry.label))
        differ(`"${entry.label}"`, existing.label && `"${existing.label}"`);
      break;
    case "diaper":
      if (existing.diaperKind !== entry.kind) differ(entry.kind, existing.diaperKind);
      break;
    case "nap":
      if (existing.endedAt === null || minute(existing.endedAt) !== minute(entry.ended_at))
        differ(`ends ${entry.ended_at}`, existing.endedAt ?? "still open");
      break;
    case "nursing": {
      const { leftMinutes, rightMinutes, lastSide, running } = existing.nursing ?? {};
      if (running) differ("over", "still in progress");
      for (const [side, here, there] of [
        ["left", entry.left_minutes, leftMinutes],
        ["right", entry.right_minutes, rightMinutes],
      ] as const)
        // Babia shows whole minutes.
        if (Math.abs((here ?? 0) - (there ?? 0)) >= 1)
          differ(`${here ?? 0} min ${side}`, `${there ?? 0} min`);
      if (entry.last_side && entry.last_side !== lastSide)
        differ(`${entry.last_side} side last`, lastSide);
      if (!sameWords(entry, existing)) out.push("other words");
      break;
    }
    case "meds":
      if (
        entry.dose !== undefined &&
        // Babia keeps a dose to two decimals.
        (existing.doseAmount === null ||
          Math.abs(existing.doseAmount - entry.dose) > 0.005 ||
          existing.doseUnit !== entry.unit)
      )
        differ(
          `${entry.dose} ${entry.unit}`,
          existing.doseAmount === null
            ? null
            : [existing.doseAmount, existing.doseUnit].filter(Boolean).join(" "),
        );
      break;
    case "weight": {
      // Babia keeps whole grams.
      const grams = Math.round(
        "pounds" in entry
          ? entry.pounds * GRAMS_PER_LB
          : Number((entry.kilograms * 1000).toPrecision(12)),
      );
      if (existing.weightGrams !== grams)
        differ(`${grams} g`, existing.weightGrams == null ? null : `${existing.weightGrams} g`);
      // The import sends a weight with no words, so these are a parent's.
      if (existing.note?.trim()) out.push("words beside it");
      break;
    }
    case "note":
      // The words stay out of the plan: they are the parent's.
      if (!sameWords(entry, existing)) out.push("other words");
      break;
  }
  return out;
}

const itemDifferences = (item: ImportItem, existing: BabiaEntry) =>
  isOlder(item, existing) ? [] : differences(item.entry, existing);

/**
 * Whether the entry in Babia is still as the import sent it, to the second. An
 * undo deletes what this takes for the import's own.
 */
export function isAsSent(entry: BatchEntry, existing: BabiaEntry): boolean {
  const same = (a: string | null, b: string) => a !== null && Date.parse(a) === Date.parse(b);
  return (
    same(existing.at, entry.at) &&
    (entry.type !== "nap" || same(existing.endedAt, entry.ended_at)) &&
    (entry.type !== "bottle" || isAmountAsSent(entry, existing)) &&
    (entry.type !== "nursing" || isNursingAsSent(entry, existing)) &&
    sameEvent(entry, existing) &&
    sameWords(entry, existing) &&
    differences(entry, existing).length === 0
  );
}

/** When a nap or a feed is over. A feed with no minutes has no known end. */
function endOf(entry: BatchEntry): number | undefined {
  if (entry.type === "nap") return Date.parse(entry.ended_at);
  if (entry.type !== "nursing") return undefined;
  const nursed = (entry.left_minutes ?? 0) + (entry.right_minutes ?? 0);
  return Date.parse(entry.at) + nursed * 60_000;
}

/** The last moment that the entry names. Babia refuses one in the future. */
export const lastMoment = (entry: BatchEntry): number => endOf(entry) ?? Date.parse(entry.at);

/** A feed that began this soon before a running timer can be the same feed (Babia's rule). */
const NEAR_TIMER_MS = 10 * 60_000;

function isBlocked(entry: BatchEntry, { type, at, endedAt, nursing }: BabiaEntry): boolean {
  if (type !== STORED_TYPE[entry.type]) return false;
  const began = Date.parse(at);
  if (entry.type === "nap") return endedAt === null && endOf(entry)! > began;
  if (entry.type !== "nursing" || !nursing?.running) return false;
  const start = Date.parse(entry.at);
  const end = endOf(entry)!;
  return end > start ? end > began : start >= began - NEAR_TIMER_MS;
}

/**
 * What to do with each item. `imported` has the ids that earlier runs saved, by
 * key. `existing` can start before `from`, the time of the export's first
 * record. An entry from before it, or from after `until`, counts only if it is
 * still in progress.
 */
export function planImport(
  items: ImportItem[],
  existing: BabiaEntry[],
  imported: Map<string, string>,
  from: string,
  until?: string,
): Plan {
  nameKeys = new Map();
  try {
    return planOf(items, existing, imported, from, until);
  } finally {
    nameKeys = undefined;
  }
}

function planOf(
  items: ImportItem[],
  existing: BabiaEntry[],
  imported: Map<string, string>,
  from: string,
  until: string | undefined,
): Plan {
  // An entry imported from a record that the parent changed since (a memo
  // added, then a new export) is free to match that record's new version.
  const taken = new Set(items.flatMap((item) => imported.get(item.key) ?? []));
  // The closest match first: of two bottles in one minute, each takes its own.
  const matched = new Map<ImportItem, BabiaEntry>();
  const at = new Map<number, BabiaEntry[]>();
  for (const entry of existing) {
    const near = at.get(minute(entry.at));
    if (near) near.push(entry);
    else at.set(minute(entry.at), [entry]);
  }
  const match = (most: number, exactly = false) => {
    for (const item of items) {
      if (imported.has(item.key) || matched.has(item)) continue;
      const found = at
        .get(minute(item.entry.at))
        ?.find(
          (e) =>
            !taken.has(e.id) &&
            matches(item, e) &&
            itemDifferences(item, e).length <= most &&
            (!exactly || Date.parse(e.at) === Date.parse(item.entry.at)),
        );
      if (!found) continue;
      taken.add(found.id);
      matched.set(item, found);
    }
  };
  match(0, true);
  match(0);
  // A bottle of two milks can be in Babia as one: then both of its parts are
  // there, and a new bottle for one of them would count that milk twice.
  const wholes = new Map<ImportItem, string>();
  // By minute, as `at`: a look at every bottle for each pair makes a long log slow.
  const bottlesAt = Map.groupBy(items.filter(isBottle), ({ entry }) => minute(entry.at));
  for (const [one, other] of splitBottles(items)) {
    if ([one, other].some((item) => imported.has(item.key) || matched.has(item))) continue;
    const near = (at.get(minute(one.entry.at)) ?? []).filter(
      (e) => e.type === "feed" && !taken.has(e.id),
    );
    const [whole] = near;
    // A bottle of its own with that amount comes first.
    const bottles = bottlesAt
      .get(minute(one.entry.at))!
      .filter((item) => !imported.has(item.key) && !matched.has(item));
    if (!whole || near.length > 1 || bottles.some(({ entry }) => sameAmount(entry, whole)))
      continue;
    taken.add(whole.id);
    const parts = [one, other].map(({ entry }) => `${entry.amount} ${entry.unit} "${entry.label}"`);
    for (const item of [one, other]) {
      matched.set(item, whole);
      wholes.set(
        item,
        `${parts.join(" and ")} in the export, one bottle of ${whole.amount} ${whole.amountUnit} in Babia`,
      );
    }
  }
  match(1);
  match(Infinity);
  const byId = new Map(existing.map((entry) => [entry.id, entry]));
  const actions = items.map((item): PlanAction => {
    const mine = imported.get(item.key);
    if (mine) {
      const now = byId.get(mine);
      const since = now
        ? !isAsSent(item.entry, now) && (differences(item.entry, now).join("; ") || "changed")
        : "deleted, or at another time";
      return { action: "imported", item, existingId: mine, ...(since ? { since } : {}) };
    }
    const match = matched.get(item);
    if (!match) return { action: "create", item };
    const differs = wholes.get(item) ?? itemDifferences(item, match).join("; ");
    return { action: "skip", item, existingId: match.id, ...(differs ? { differs } : {}) };
  });
  const mine = new Set(imported.values());
  const onlyInBabia = existing.filter(
    (e) =>
      !taken.has(e.id) &&
      !mine.has(e.id) &&
      minute(e.at) >= minute(from) &&
      (until === undefined || minute(e.at) <= minute(until)),
  );
  // Few entries are in progress, and a long log makes a look at all of them slow.
  const running = existing.filter(
    ({ type, endedAt, nursing }) =>
      (type === STORED_TYPE.nap && endedAt === null) || nursing?.running,
  );
  const blocked = actions.flatMap(({ action, item }) => {
    const by = action === "create" && running.find((e) => isBlocked(item.entry, e));
    return by ? [{ item, by }] : [];
  });
  return { actions, onlyInBabia, blocked };
}

/** The ids that are in Babia in the minutes of these items. */
export function idsBeside(items: ImportItem[], existing: BabiaEntry[]): string[] {
  const minutes = new Set(items.map(({ entry }) => minute(entry.at)));
  return existing.filter(({ at }) => minutes.has(minute(at))).map(({ id }) => id);
}

/** Calls of up to 20 entries, in order, with a record's own entries in one call. */
export function batches(items: ImportItem[]): ImportItem[][] {
  const out: ImportItem[][] = [];
  for (let i = 0; i < items.length;) {
    let next = i + 1;
    while (next < items.length && items[next]!.source.source === items[i]!.source.source) next++;
    const group = items.slice(i, next);
    if (group.length > MAX_BATCH)
      throw new Error(`one record makes ${group.length} entries, more than one call takes`);
    const last = out.at(-1);
    if (last && last.length + group.length <= MAX_BATCH) last.push(...group);
    else out.push(group);
    i = next;
  }
  return out;
}
