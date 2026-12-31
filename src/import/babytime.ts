/**
 * Strict parser for BabyTime (베이비타임) monthly text exports.
 *
 * Format: one file per month, inside a zip that holds the same entries twice,
 * oldest first (`activity_<BabyName>_<yyyymm>_asc.txt`) and newest first
 * (`_desc.txt`). The English layout, with no suffix, comes from the synthetic
 * sample in the CRAN package babyTimeR. Each entry is a block that ends with
 * a line of `=`:
 *
 *   2024-11-27 05:41 AM ~ 2024-11-27 06:20 AM
 *   Type: Night Sleep
 *   Duration: 39 (min)
 *   ====================
 *   2024-11-27 05:35 AM
 *   Type: Pumped Milk
 *   Pumped Milk Total Amount(ml): 5 (fl_oz)
 *   ====================
 *
 * Note the amount label says `(ml)` even when the value is in fl_oz: the
 * unit in parentheses after the number is authoritative.
 *
 * A Korean export has the same layout with Korean labels, which `KOREAN_TYPES`
 * and `KOREAN_FIELDS` turn into one set of names. The Korean labels come from
 * the exports of December 2026.
 *
 * Strict on purpose: an unknown type or field label is an error quoting the
 * line, never a guess. Mangling a family's history silently is the one
 * outcome worse than stopping.
 */

import { crc32, inflateRawSync } from "node:zlib";
import { momentsOf, type WallTime } from "./timezone.ts";
import { lookup, ParseError, TooLargeError } from "./parse-error.ts";
import type { AmountUnit, BreastSide, NeutralEntry, ParsedExport, SourceRef } from "./types.ts";

const SEPARATOR = /^={10,}$/;
const DATE_LINE =
  /^(\d{4})-(\d{2})-(\d{2}) (\d{1,2}):(\d{2}) (AM|PM)(?: ~ (\d{4})-(\d{2})-(\d{2}) (\d{1,2}):(\d{2}) (AM|PM))?$/;
const FILE_NAME = /^activity_(.+)_\d{6}(?:_(?:asc|desc))?\.(txt|zip)$/i;

/** Korean type labels, under this parser's own names. */
const KOREAN_TYPES: Record<string, string> = {
  분유: "Formula",
  유축수유: "Pumped Milk",
  모유: "Breastfeeding",
  "모유(왼쪽)": "Breastfeeding (Left)",
  "모유(오른쪽)": "Breastfeeding (Right)",
  "모유(양쪽)": "Breastfeeding (Both)",
  "모유(왼쪽 후 오른쪽)": "Breastfeeding (Left then Right)",
  "모유(오른쪽 후 왼쪽)": "Breastfeeding (Right then Left)",
  기저귀: "Diaper",
  낮잠: "Daytime Sleep",
  밤잠: "Night Sleep",
  목욕: "Bath",
};

/** Records that are only a name, a time, and maybe a memo. They keep their own name. */
const KOREAN_NOTES = /^(기타|터미타임|기록[A-Z])$/;

const KOREAN_FIELDS: Record<string, string> = {
  "기록 종류": "Type",
  소요시간: "Duration",
  "분유 총 양(ml)": "Formula Total Amount(ml)",
  "유축수유 총 양(ml)": "Pumped Milk Total Amount(ml)",
  "유축수유 총 시간": "Pumped Milk Total Time",
  "모유 왼쪽 시간": "Left Time",
  "모유 오른쪽 시간": "Right Time",
  "배변 형태": "Diaper Kind",
  배변색: "Stool Color",
};

const DIAPER_KINDS: Record<string, "wet" | "dirty" | "both"> = {
  소변: "wet",
  대변: "dirty",
  둘다: "both",
};

const MEMO = /^(?:Memo|메모):/;
/** A photo's line comes last, after the memo. */
const PHOTO = /^image: (\S+\.(?:jpe?g|png|heic|webp))$/i;

interface Line {
  line: number;
  text: string;
}

interface Block {
  startLine: number;
  lines: Line[];
}

function fail(file: string, line: number, text: string, message: string): never {
  throw new ParseError(message, file, line, text);
}

/** The date and time of six parts of a date line, or undefined if no calendar or clock has it. */
function toWall(parts: string[]): WallTime | undefined {
  const [year, month, day, clock, minute] = parts.map(Number) as [
    number,
    number,
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return undefined;
  // A year before that is a damaged file.
  if (year < 2000 || clock < 1 || clock > 12 || minute > 59) return undefined;
  return { year, month, day, hour: (clock % 12) + (parts[5] === "PM" ? 12 : 0), minute };
}

interface Field extends Line {
  value: string;
}

/** "5 (fl_oz)" / "120 (ml)" -> amount + unit. The parenthesised unit wins. */
function parseAmount(file: string, field: Field): { amount: number; unit: AmountUnit } {
  const m = /^([\d.]+) \((fl_oz|ml|oz)\)$/.exec(field.value);
  const amount = Number(m?.[1]);
  if (!m || !(amount >= 0))
    fail(file, field.line, field.text, 'cannot read the amount (want "120 (ml)")');
  return { amount, unit: m[2] === "ml" ? "ml" : "oz" };
}

function parseMinutes(file: string, field: Field): number {
  const m = /^(\d{1,6}) \((?:min|분)\)$/.exec(field.value);
  if (!m) fail(file, field.line, field.text, 'cannot read the duration (want "39 (min)")');
  return Number(m[1]);
}

interface Fields {
  map: Map<string, Field>;
  memo?: string;
  photo?: string;
}

function readFields(file: string, block: Block): Fields {
  const map = new Map<string, Field>();
  const rest = block.lines.slice(1);
  while (rest.at(-1)?.text.trim() === "") rest.pop();
  // Photo lines come last, one for each photo.
  let photo: string | undefined;
  while (/^image:/i.test(rest.at(-1)?.text.trim() ?? "")) {
    const last = rest.pop()!;
    const name = PHOTO.exec(last.text.trim())?.[1];
    if (!name) fail(file, last.line, last.text, "cannot read this photo line");
    photo = name;
  }
  let memo: string | undefined;
  for (let i = 0; i < rest.length; i++) {
    const { line, text } = rest[i]!;
    if (text.trim() === "") continue;
    if (MEMO.test(text)) {
      // A memo runs to the end of the block and may span lines.
      memo = [text.replace(MEMO, ""), ...rest.slice(i + 1).map((l) => l.text)].join("\n").trim();
      break;
    }
    const colon = text.indexOf(": ");
    if (colon < 0) fail(file, line, text, 'expected "Label: value"');
    const label = text.slice(0, colon).trim();
    const name = lookup(KOREAN_FIELDS, label) ?? label;
    if (map.has(name)) fail(file, line, text, "the same field twice");
    map.set(name, { value: text.slice(colon + 2).trim(), line, text });
  }
  return { map, ...(memo ? { memo } : {}), ...(photo ? { photo } : {}) };
}

const SIDES: Record<string, BreastSide> = {
  Left: "left",
  Right: "right",
  Both: "both",
  "Left then Right": "left then right",
  "Right then Left": "right then left",
};

function parseBlock(file: string, block: Block, timeZone: string): NeutralEntry {
  const head = block.lines[0]!;
  const dm = DATE_LINE.exec(head.text.trim());
  if (!dm) fail(file, head.line, head.text, 'expected a date line like "2026-09-05 02:15 AM"');
  const fields = readFields(file, block);
  const typeField = fields.map.get("Type");
  if (!typeField) fail(file, head.line, head.text, 'block has no "Type:" line');
  const type = lookup(KOREAN_TYPES, typeField.value) ?? typeField.value;
  const source: SourceRef = { file, line: head.line };
  const durationField = fields.map.get("Duration");
  const duration = durationField && parseMinutes(file, durationField);

  // The hour that comes twice when the clocks go back gives a time two
  // moments. The recorded duration says which; without one, the first that
  // keeps the end after the start, and the plan names the record.
  const moments = (parts: string[]) => {
    const wall = toWall(parts);
    if (!wall) fail(file, head.line, head.text, "no calendar or clock has this date and time");
    return momentsOf(wall, timeZone);
  };
  const starts = moments(dm.slice(1, 7));
  const ends = dm[7] ? moments(dm.slice(7, 13)) : [undefined];
  if (starts.length === 0 || ends.length === 0)
    fail(
      file,
      head.line,
      head.text,
      `no clock in ${timeZone} showed this time, because the clocks went forward. Is the time zone correct?`,
    );
  const ranges = starts.flatMap((start) =>
    ends.map((end) => ({
      start,
      end,
      span: end === undefined ? 0 : (Date.parse(end) - Date.parse(start)) / 60_000,
    })),
  );
  const possible = ranges.filter((r) => r.span >= 0);
  if (possible.length === 0) fail(file, head.line, head.text, "end time is before start time");
  const agrees = (r: { span: number }) =>
    duration === undefined || Math.abs(duration - r.span) <= 1;
  const agreeing = dm[7] ? possible.filter(agrees) : possible;
  const [range] = agreeing;
  if (!range)
    fail(
      file,
      head.line,
      head.text,
      `Duration ${duration} min does not match the ${possible[0]!.span} min between the times`,
    );
  if (agreeing.length > 1) source.twoMoments = true;
  const { start: at, end: endedAt } = range;
  const base = {
    at,
    ...(endedAt ? { endedAt } : {}),
    ...(fields.memo ? { memo: fields.memo } : {}),
    ...(fields.photo ? { photo: fields.photo } : {}),
    source,
  };

  /** Refuse any field the type does not list: same rule as Babia's tools. */
  const only = (...allowed: string[]) => {
    for (const [label, f] of fields.map)
      if (label !== "Type" && !allowed.includes(label))
        fail(file, f.line, f.text, `unknown field on Type: ${type}`);
  };
  const minutes = (label: string) => {
    const f = fields.map.get(label);
    return f && parseMinutes(file, f);
  };
  const amount = (label: string) => {
    const f = fields.map.get(label);
    return f && parseAmount(file, f);
  };
  const durationMin = duration === undefined ? {} : { durationMin: duration };

  const side = /^Breastfeeding(?: \((.+)\))?$/.exec(type);
  const sides = lookup(SIDES, side?.[1]);
  if (side && (side[1] === undefined || sides)) {
    only("Duration", "Left Time", "Right Time");
    const [leftMin, rightMin] = [minutes("Left Time"), minutes("Right Time")];
    return {
      ...base,
      kind: "breastfeeding",
      ...durationMin,
      ...(sides ? { side: sides } : {}),
      ...(leftMin === undefined ? {} : { leftMin }),
      ...(rightMin === undefined ? {} : { rightMin }),
    };
  }
  if (KOREAN_NOTES.test(type)) {
    only("Duration");
    return { ...base, kind: "note", title: type, ...durationMin };
  }

  switch (type) {
    case "Night Sleep":
    case "Daytime Sleep":
    case "Sleep":
      only("Duration");
      return {
        ...base,
        // A start and a duration are an end too.
        ...(endedAt || !duration
          ? {}
          : { endedAt: new Date(Date.parse(at) + duration * 60_000).toISOString() }),
        kind: "sleep",
        night: type === "Night Sleep",
      };
    case "Pumped Milk": {
      only("Pumped Milk Total Amount(ml)", "Pumped Milk Total Time", "Duration");
      const total = amount("Pumped Milk Total Amount(ml)");
      if (duration || minutes("Pumped Milk Total Time")) source.hadLength = true;
      return { ...base, kind: "bottle", milk: "breast milk", ...total };
    }
    case "Formula":
    case "Bottle": {
      const label = `${type} Total Amount(ml)`;
      only(label, "Formula Name", "Duration");
      const name = fields.map.get("Formula Name")?.value;
      if (duration) source.hadLength = true;
      return {
        ...base,
        kind: "bottle",
        milk: "formula",
        ...amount(label),
        ...(name ? { label: name } : {}),
      };
    }
    case "Diaper": {
      only("Diaper Kind", "Stool Color", "Duration");
      const kindField = fields.map.get("Diaper Kind");
      const diaperKind = lookup(DIAPER_KINDS, kindField?.value);
      if (!diaperKind) {
        const at_ = kindField ?? typeField;
        fail(file, at_.line, at_.text, `cannot read what was in the diaper`);
      }
      const color = fields.map.get("Stool Color");
      if (color && !/^[0-9A-F]{6}$/i.test(color.value))
        fail(file, color.line, color.text, "cannot read the poop color");
      return {
        ...base,
        kind: "diaper",
        diaperKind,
        ...(color ? { stoolColor: color.value.toUpperCase() } : {}),
      };
    }
    case "Pee":
    case "Poop":
    case "Pee & Poop":
      only();
      return {
        ...base,
        kind: "diaper",
        diaperKind: type === "Pee" ? "wet" : type === "Poop" ? "dirty" : "both",
      };
    case "Bath":
      only("Duration");
      return { ...base, kind: "bath", ...durationMin };
    case "Note":
      only();
      if (!fields.memo) fail(file, head.line, head.text, "Type: Note has no Memo text");
      return { ...base, kind: "note" };
    case "Pumping": {
      only(
        "Duration",
        "Pumping Total Amount(ml)",
        "Pumping Left Amount(ml)",
        "Pumping Right Amount(ml)",
      );
      const total = amount("Pumping Total Amount(ml)");
      const left = amount("Pumping Left Amount(ml)");
      const right = amount("Pumping Right Amount(ml)");
      return {
        ...base,
        kind: "pumping",
        ...durationMin,
        ...(total ? { total } : {}),
        ...(left ? { left } : {}),
        ...(right ? { right } : {}),
      };
    }
    case "Medicine": {
      only("Medicine Name", "Medicine Amount(ml)");
      const medicine = fields.map.get("Medicine Name")?.value;
      if (!medicine) fail(file, head.line, head.text, "Type: Medicine has no Medicine Name");
      const dose = amount("Medicine Amount(ml)");
      return {
        ...base,
        kind: "medicine",
        medicine,
        ...(dose ? { dose: dose.amount, doseUnit: dose.unit } : {}),
      };
    }
    case "Baby Food": {
      // babyTimeR: the line after Type is "<food>: <amount>", no label.
      const food = [...fields.map].find(([label]) => label !== "Type");
      if (!food) fail(file, head.line, head.text, "Type: Baby Food has no food line");
      only(food[0]);
      return { ...base, kind: "baby-food", food: food[0], amountText: food[1].value };
    }
    default:
      return fail(file, typeField.line, typeField.text, "unknown Type");
  }
}

export function parseExportText(file: string, text: string, timeZone: string): ParsedExport {
  const nameMatch = FILE_NAME.exec(file);
  if (!nameMatch) {
    fail(file, 1, file, "file name must look like activity_<BabyName>_<yyyymm>.txt");
  }
  const babyName = nameMatch[1]!.normalize("NFC");
  const entries: NeutralEntry[] = [];
  let block: Block | undefined;
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const flush = () => {
    const filled = block?.lines.filter(({ text }) => text.trim() !== "") ?? [];
    // A block holding only a date line is padding BabyTime emits; skip it.
    if (block && (filled.length > 1 || (filled[0] && !DATE_LINE.test(filled[0].text.trim()))))
      // An empty line can come before the date.
      entries.push(
        parseBlock(
          file,
          { ...block, lines: block.lines.slice(block.lines.indexOf(filled[0]!)) },
          timeZone,
        ),
      );
    block = undefined;
  };
  lines.forEach((raw, i) => {
    const line = i + 1;
    if (SEPARATOR.test(raw.trim())) {
      flush();
    } else {
      block ??= { startLine: line, lines: [] };
      block.lines.push({ line, text: raw });
    }
  });
  flush();
  entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return { app: "babytime", babyName, entries };
}

/**
 * Merge several monthly files into one list, oldest first. A sleep that
 * crosses a month boundary is whole in one of the files. Files whose months
 * overlap hold some records twice, so records that are the same in every
 * field are kept once. Any difference keeps both.
 *
 * One file can hold two equal records of one minute too, from two carers or
 * from a double tap. Both stay, and `dropRepeats` can leave one out. Equal
 * records with an end are one event.
 */
export function mergeExports(exports_: ParsedExport[]): NeutralEntry[] {
  /** How often each record is in `merged`. */
  const kept = new Map<string, number>();
  const merged: NeutralEntry[] = [];
  for (const { entries } of exports_) {
    const here = new Map<string, number>();
    for (const entry of entries) {
      const { source: _where, ...record } = entry;
      const key = JSON.stringify(record);
      const nth = (here.get(key) ?? 0) + 1;
      here.set(key, nth);
      if (nth <= (kept.get(key) ?? 0) || (nth > 1 && entry.endedAt !== undefined)) continue;
      kept.set(key, nth);
      // The first keeps the key that it has alone, and each other one gets its own.
      merged.push(nth === 1 ? entry : { ...entry, id: `repeat:${nth}` });
    }
  }
  return merged.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** The most text an export can hold: 1,500 records take about 150 KB. */
export const MAX_TEXT = 64 * 1024 * 1024;

/** Read the .txt inside a BabyTime .zip (stored or deflated): the oldest-first one of two. */
export function unzipExportText(
  file: string,
  bytes: Uint8Array,
  maxText = MAX_TEXT,
): { name: string; text: string; /** In bytes, as in the zip. */ size: number } {
  const buf = Buffer.from(bytes);
  // End of central directory: scan back for its signature.
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 22 - 65_536; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) fail(file, 1, file, "not a zip file (no end-of-central-directory)");
  /** Each read stays in the file: a broken zip stops here, not in a read. */
  const inFile = (end: number) => {
    if (end > buf.length) fail(file, 1, file, "corrupt zip: an offset points past the end");
  };
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const texts: {
    name: string;
    at: number;
    method: number;
    crc: number;
    packed: number;
    size: number;
  }[] = [];
  for (let n = 0; n < count; n++) {
    inFile(offset + 46);
    if (buf.readUInt32LE(offset) !== 0x02014b50) {
      fail(file, 1, file, "corrupt zip central directory");
    }
    const method = buf.readUInt16LE(offset + 10);
    const crc = buf.readUInt32LE(offset + 16);
    const packed = buf.readUInt32LE(offset + 20);
    const size = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const at = buf.readUInt32LE(offset + 42);
    inFile(offset + 46 + nameLen + extraLen + commentLen);
    const name = buf.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    offset += 46 + nameLen + extraLen + commentLen;
    if (name.toLowerCase().endsWith(".txt"))
      texts.push({ name: name.split("/").pop()!, at, method, crc, packed, size });
  }
  const ascending = texts.filter((t) => /_asc\.txt$/i.test(t.name));
  const found = ascending.length > 0 ? ascending : texts;
  if (found.length !== 1) {
    fail(file, 1, file, `expected one .txt in the zip, found ${found.length}`);
  }
  // Only the export is opened, and no bigger than a log of many years.
  const { name, at, method, crc, packed, size } = found[0]!;
  if (size > maxText)
    throw new TooLargeError(`the text is ${size} bytes, more than ${maxText}`, file, 1, name);
  inFile(at + 30);
  const dataStart = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
  inFile(dataStart + packed);
  const data = buf.subarray(dataStart, dataStart + packed);
  let raw: Buffer | undefined;
  try {
    raw =
      method === 0
        ? data
        : method === 8
          ? inflateRawSync(data, { maxOutputLength: Math.max(size, 1) })
          : undefined;
  } catch {
    fail(file, 1, name, "the text does not unpack to the size the zip gives");
  }
  if (!raw) fail(file, 1, name, `unsupported zip compression method ${method}`);
  if (raw.length !== size)
    fail(file, 1, name, "the text does not unpack to the size the zip gives");
  if (crc32(raw) !== crc) fail(file, 1, name, "the text is damaged, so ask for the export again");
  return { name, text: raw.toString("utf8"), size };
}

export const isZip = (name: string) => /\.zip$/i.test(name);

/** One file as BabyTime sends it, a .txt or a .zip. */
export function parseBabytime(name: string, bytes: Uint8Array, timeZone: string): ParsedExport {
  const { name: inner, text } = isZip(name)
    ? unzipExportText(name, bytes)
    : { name, text: Buffer.from(bytes).toString("utf8") };
  return parseExportText(inner, text, timeZone);
}
