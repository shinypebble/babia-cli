/**
 * The readers for a program that has no command line: Babia itself uses them
 * for the import in the app (`@shinypebbletech/babia/import`). Pure: no files,
 * no network, and no text for a person. Both programs make the same keys, so a
 * second import finds what the first one saved, whichever program did it.
 */
import { isZip, MAX_TEXT, mergeExports, parseExportText, unzipExportText } from "./babytime.ts";
import { parseHuckleberryText } from "./huckleberry.ts";
import type { BatchEntry } from "./map.ts";
import { dropRepeats, parseNaraText, splitMixed } from "./nara.ts";
import { TooLargeError } from "./parse-error.ts";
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
  /**
   * The most bytes of text that all files have together, for a program that
   * reads files of strangers. A .zip counts with its text and not with its
   * photos, and one with more is refused before it is unpacked.
   */
  maxText?: number;
  /**
   * The most records of one minute, for the same kind of program. The readers and
   * the plan compare all records of a minute with each other, so a made-up file
   * with thousands of them would keep the program busy for minutes.
   */
  maxInMinute?: number;
  /** The most rows of a CSV file, for the same kind of program: a row can be two bytes. */
  maxRows?: number;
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
     * "too-large": more than `maxText`, `maxInMinute`, or `maxRows`.
     */
    readonly reason: "many-files" | "time-zone" | "too-large" | "two-babies" | "no-entries",
    readonly details: { babies?: number; unread?: UnreadRow[] } = {},
  ) {
    super(reason);
    this.name = "ExportError";
  }
}

/**
 * The text of each file. A plain file is measured before it is decoded and a
 * .zip before it is unpacked, and all of them open before the first one is read.
 */
function textsOf(app: SourceApp, files: ExportFile[], maxText?: number) {
  let left = maxText ?? Number.POSITIVE_INFINITY;
  return files.map(({ name, bytes }) => {
    if (app === "babytime" && isZip(name))
      try {
        const opened = unzipExportText(name, bytes, Math.min(left, MAX_TEXT));
        left -= opened.size;
        return opened;
      } catch (error) {
        // The command line names no limit, and tells the parent about the reader's own.
        if (error instanceof TooLargeError && maxText !== undefined)
          throw new ExportError("too-large");
        throw error;
      }
    if (bytes.length > left) throw new ExportError("too-large");
    left -= bytes.length;
    return { name, text: Buffer.from(bytes).toString("utf8") };
  });
}

/** Every record of the files, oldest first, and each one once. */
export function readExports(
  app: SourceApp,
  files: ExportFile[],
  {
    timeZone = "",
    dropRepeats: drop = false,
    problemOf,
    maxText,
    maxInMinute,
    maxRows,
  }: ReadOptions,
): Records {
  if (app !== "babytime" && files.length > 1) throw new ExportError("many-files");
  if (app !== "nara")
    try {
      assertTimeZone(timeZone);
    } catch {
      throw new ExportError("time-zone");
    }
  const parsed = textsOf(app, files, maxText).map(({ name, text }): ParsedExport => {
    if (app === "babytime") return parseExportText(name, text, timeZone);
    try {
      return app === "nara"
        ? parseNaraText(name, text, maxRows)
        : parseHuckleberryText(name, text, timeZone, problemOf, maxRows);
    } catch (error) {
      if (error instanceof TooLargeError) throw new ExportError("too-large");
      throw error;
    }
  });
  const names = [...new Set(parsed.map(({ babyName }) => babyName))];
  if (names.length > 1) throw new ExportError("two-babies", { babies: names.length });
  const merged = mergeExports(parsed);
  if (maxInMinute !== undefined) {
    const counts = new Map<number, number>();
    for (const { at } of merged) {
      const minute = Math.floor(Date.parse(at) / 60_000);
      const count = (counts.get(minute) ?? 0) + 1;
      if (count > maxInMinute) throw new ExportError("too-large");
      counts.set(minute, count);
    }
  }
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
