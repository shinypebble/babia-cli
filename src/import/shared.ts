/**
 * The readers for a program that has no command line: Babia itself uses them
 * for the import in the app (`@shinypebbletech/babia/import`). Pure: no files,
 * no network, and no text for a person. Both programs make the same keys, so a
 * second import finds what the first one saved, whichever program did it.
 */
import { mergeExports, parseBabytime } from "./babytime.ts";
import { parseHuckleberryText } from "./huckleberry.ts";
import type { BatchEntry } from "./map.ts";
import { dropRepeats, parseNaraText, splitMixed } from "./nara.ts";
import { assertTimeZone } from "./timezone.ts";
import type { NeutralEntry, ParsedExport, SourceApp, Unread, UnreadRow } from "./types.ts";

export {
  type BatchEntry,
  type ImportItem,
  type MapOptions,
  type Mapped,
  mapEntries,
} from "./map.ts";
export { ParseError } from "./parse-error.ts";
export { type BabiaEntry, lastMoment, type Plan, type PlanAction, planImport } from "./plan.ts";
export type { NeutralEntry, SourceApp, Unread } from "./types.ts";

export interface ExportFile {
  /** Only the name, without its folder. */
  name: string;
  bytes: Uint8Array;
}

export interface ReadOptions {
  /** Where the parent logged. Needed for each app but nara, whose export has its own. */
  timeZone?: string;
  /** Keep one of two equal bottles or diapers in the same minute. */
  dropRepeats?: boolean;
  /**
   * Why Babia refuses an entry, with none of the parent's words. Only the reader
   * of Huckleberry uses it: a row with a problem goes to `unread`.
   */
  problemOf: (entry: BatchEntry) => string | undefined;
}

export interface Records {
  /** "" if the export does not name its baby. */
  nameInExport: string;
  entries: NeutralEntry[];
  /** Records left out because another one says the same: two files both have it. */
  sameTwice: number;
  /** Equal bottles or diapers in one minute. */
  repeats: number;
  /** Bottles of two milks that become two bottles. */
  split: number;
  /** Rows that the reader does not know, so they do not move. */
  unread: UnreadRow[];
}

/** The files are no import as they are. A `ParseError` says where a file cannot be read. */
export class ExportError extends Error {
  constructor(
    /**
     * "many-files": only BabyTime gives more than one file for a baby. Two files
     * of another app can be two children, and nothing in them says so.
     */
    readonly reason: "many-files" | "time-zone" | "two-babies" | "no-entries",
    readonly details: { babies?: number; unread?: UnreadRow[] } = {},
  ) {
    super(reason);
    this.name = "ExportError";
  }
}

/** Every record of the files, oldest first, and each one once. */
export function readExports(
  app: SourceApp,
  files: ExportFile[],
  { timeZone = "", dropRepeats: drop = false, problemOf }: ReadOptions,
): Records {
  if (app !== "babytime" && files.length > 1) throw new ExportError("many-files");
  if (app !== "nara")
    try {
      assertTimeZone(timeZone);
    } catch {
      throw new ExportError("time-zone");
    }
  const parsed = files.map(({ name, bytes }): ParsedExport => {
    if (app === "babytime") return parseBabytime(name, bytes, timeZone);
    const text = Buffer.from(bytes).toString("utf8");
    return app === "nara"
      ? parseNaraText(name, text)
      : parseHuckleberryText(name, text, timeZone, problemOf);
  });
  const names = [...new Set(parsed.map(({ babyName }) => babyName))];
  if (names.length > 1) throw new ExportError("two-babies", { babies: names.length });
  const merged = mergeExports(parsed);
  const single = dropRepeats(merged);
  const records = drop ? single : merged;
  const entries = splitMixed(records);
  const unread = parsed.flatMap((each) => each.unread ?? []);
  if (!entries.length) throw new ExportError("no-entries", { unread });
  return {
    nameInExport: names[0]!,
    entries,
    sameTwice: parsed.reduce((sum, { entries: { length } }) => sum + length, 0) - merged.length,
    repeats: merged.length - single.length,
    split: entries.length - records.length,
    unread,
  };
}

/** Every line, because a parent needs each one to add its row by hand. */
export function groupUnread(unread: UnreadRow[]): Unread {
  const entries = new Map<string, Unread["entries"][number]>();
  for (const { line, type, problem } of unread) {
    const key = JSON.stringify([type, problem]);
    const group = entries.get(key) ?? { type, problem, lines: [] };
    group.lines.push(line);
    entries.set(key, group);
  }
  return { count: unread.length, entries: [...entries.values()] };
}
