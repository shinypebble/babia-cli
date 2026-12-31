import { readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { describe, expect, test } from "bun:test";
import {
  mergeExports,
  parseBabytime,
  parseExportText,
  unzipExportText,
} from "../../src/import/babytime.ts";
import { dropRepeats } from "../../src/import/nara.ts";
import { ParseError } from "../../src/import/parse-error.ts";
import { momentsOf } from "../../src/import/timezone.ts";

const TZ = "Asia/Seoul";
const bytes = (name: string) => readFileSync(`${import.meta.dir}/../fixtures/${name}`);
const parseFile = (name: string) => parseBabytime(name, bytes(name), TZ);

describe("timezone", () => {
  test("fixed-offset zone", () => {
    expect(momentsOf({ year: 2026, month: 9, day: 5, hour: 2, minute: 15 }, TZ)).toEqual([
      "2026-09-05T02:15:00+09:00",
    ]);
  });
  test("DST zone picks the offset in force that day", () => {
    const wall = { year: 2026, month: 7, day: 5, hour: 2, minute: 15 };
    expect(momentsOf(wall, "America/Chicago")).toEqual(["2026-07-05T02:15:00-05:00"]);
    expect(momentsOf({ ...wall, month: 1 }, "America/Chicago")).toEqual([
      "2026-01-05T02:15:00-06:00",
    ]);
  });
  test("unknown zone throws", () => {
    expect(() =>
      momentsOf({ year: 2026, month: 1, day: 1, hour: 0, minute: 0 }, "Mars/Olympus"),
    ).toThrow();
  });
});

describe("an export", () => {
  test("parses every mapped type with zone offsets", () => {
    const { babyName, entries } = parseFile("activity_Mina_202609.txt");
    expect(babyName).toBe("Mina");
    expect(entries.map((e) => e.kind)).toEqual([
      "bottle",
      "sleep",
      "diaper",
      "breastfeeding",
      "bottle",
      "diaper",
      "bath",
      "note",
      "sleep",
    ]);
    const first = entries[0]!;
    expect(first).toMatchObject({
      kind: "bottle",
      amount: 120,
      unit: "ml",
      milk: "breast milk",
      at: "2026-09-05T02:15:00+09:00",
    });
    // Label says (ml); the parenthesised unit is authoritative.
    expect(entries[4]).toMatchObject({ kind: "bottle", amount: 4.5, unit: "oz" });
    expect(entries[3]).toMatchObject({ kind: "breastfeeding", side: "left", durationMin: 20 });
    expect(entries[5]).toMatchObject({ kind: "diaper", diaperKind: "dirty", memo: "greenish" });
    expect(entries[7]).toMatchObject({
      kind: "note",
      memo: "first smile today\nstill smiling",
    });
  });

  test("sleep crossing the month boundary stays whole", () => {
    const sept = parseFile("activity_Mina_202609.txt");
    const oct = parseFile("activity_Mina_202610.txt");
    const merged = mergeExports([sept, oct]);
    const crossing = merged.filter((e) => e.kind === "sleep").at(-1)!;
    expect(crossing).toMatchObject({
      at: "2026-09-30T23:40:00+09:00",
      endedAt: "2026-10-01T02:10:00+09:00",
    });
    // Merging the same month twice collapses exact duplicates.
    expect(mergeExports([sept, sept]).length).toBe(sept.entries.length);
  });

  test("zip export parses like the txt inside it", () => {
    const text = bytes("activity_Mina_202610.txt").toString();
    // Built here, so that the repository needs no binary file.
    const zip = storedZip([["activity_Mina_202610.txt", text]]);
    const { entries } = parseBabytime("activity_Mina_202610.zip", zip, TZ);
    expect(entries.length).toBe(2);
    expect(entries[1]).toMatchObject({ kind: "pumping", total: { amount: 180, unit: "ml" } });
  });
});

test("the recorded duration says which of two repeated hours it was", () => {
  // The clocks in Chicago go back at 2 AM on 2026-11-01.
  const feed = (start: string, end: string, minutes: number) =>
    parseExportText(
      "activity_Mina_202611.txt",
      `2026-11-01 ${start} ~ 2026-11-01 ${end}\nType: Breastfeeding (Left)\n` +
        `Duration: ${minutes} (min)\n====================\n`,
      "America/Chicago",
    ).entries[0];
  expect(feed("01:45 AM", "02:05 AM", 20)).toMatchObject({
    at: "2026-11-01T01:45:00-06:00",
    endedAt: "2026-11-01T02:05:00-06:00",
  });
  expect(feed("01:45 AM", "02:05 AM", 80)).toMatchObject({ at: "2026-11-01T01:45:00-05:00" });
  expect(feed("01:50 AM", "01:10 AM", 20)).toMatchObject({
    at: "2026-11-01T01:50:00-05:00",
    endedAt: "2026-11-01T01:10:00-06:00",
  });
  expect(() => feed("01:45 AM", "02:05 AM", 45)).toThrow(/does not match/);
  expect(() => feed("03:45 AM", "03:05 AM", 20)).toThrow(/before start/);
});

test("every photo line goes, and one that is not a photo stops the import", () => {
  const feed = (photos: string) =>
    parseExportText(
      "activity_Mina_202609.txt",
      "2026-09-05 03:00 PM ~ 2026-09-05 03:20 PM\nType: Breastfeeding (Left)\n" +
        `Duration: 20 (min)\nMemo: two photos\n${photos}====================\n`,
      "Asia/Seoul",
    ).entries[0];
  expect(feed("image: a_0.jpg\nimage: a_1.jpg\n")).toMatchObject({
    memo: "two photos",
    photo: "a_0.jpg",
  });
  expect(() => feed("image: a_0.jpg, a_1.jpg\n")).toThrow(/cannot read this photo line/);
});

test("two records of one minute stay two when anything differs", () => {
  const block = (kind: string) =>
    `2026-09-05 02:15 AM\n기록 종류: 기저귀 \n배변 형태: ${kind}\n====================\n`;
  const parsed = parseExportText(
    "activity_Mina_202609.txt",
    block("소변") + block("대변") + block("소변"),
    TZ,
  );
  const merged = mergeExports([parsed]);
  expect(merged).toMatchObject([
    { diaperKind: "wet" },
    { diaperKind: "dirty" },
    { diaperKind: "wet", id: "repeat:2" },
  ]);
  // The equal one goes only if the parent says so.
  expect(dropRepeats(merged)).toMatchObject([{ diaperKind: "wet" }, { diaperKind: "dirty" }]);
});

test("a packed zip opens, but not past the size it claims", () => {
  const text = "a".repeat(1_000_000);
  const file = "activity_Mina_202610.txt";
  expect(unzipExportText("a.zip", storedZip([[file, text]], {})).text).toBe(text);
  expect(unzipExportText("a.zip", storedZip([[file, ""]], {})).text).toBe("");
  for (const [claimedSize, reason] of [
    [1_000, /does not unpack/],
    [100 * 1024 * 1024, /more than/],
  ] as const)
    expect(() => unzipExportText("a.zip", storedZip([[file, text]], { claimedSize }))).toThrow(
      reason,
    );
});

test("a zip whose offsets point past its end stops with a clear error", () => {
  const zip = storedZip([["activity_Mina_202610.txt", "x"]]);
  const central = Buffer.from(zip).lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  new DataView(zip.buffer).setUint32(central + 42, 0xfffffff0, true);
  expect(() => unzipExportText("a.zip", zip)).toThrow(/points past the end/);
});

test("a zip with both orders reads the oldest-first file", () => {
  const file = "activity_두부_202609_asc.txt";
  const text = bytes("activity_Dubu_202609_asc.txt").toString();
  const zip = storedZip([
    [file.replace("_asc", "_desc"), "not read"],
    [file, text],
  ]);
  expect(unzipExportText("activity.zip", zip)).toEqual({ name: file, text });
  expect(parseExportText(file, text.replaceAll("\n", "\r\n"), TZ)).toEqual(
    parseExportText(file, text, TZ),
  );
  expect(parseExportText(file, text, TZ).babyName).toBe("두부");
});

describe("strictness", () => {
  const parse = (text: string) => () => parseExportText("activity_Mina_202609.txt", text, TZ);

  test("unknown Type fails loudly, quoting the line", () => {
    expect(parse("2026-09-05 02:15 AM\nType: 수유\n====================\n")).toThrow(ParseError);
    expect(parse("2026-09-05 02:15 AM\nType: 수유\n====================\n")).toThrow(
      /unknown Type\n.*수유/,
    );
  });

  test("unknown field on a known Type fails", () => {
    expect(parse("2026-09-05 02:15 AM\nType: Pee\nColor: yellow\n====================\n")).toThrow(
      /unknown field on Type: Pee/,
    );
  });

  test("an amount that is no number fails", () => {
    expect(
      parse(
        "2026-09-05 02:15 AM\nType: Pumped Milk\nPumped Milk Total Amount(ml): some (ml)\n" +
          "====================\n",
      ),
    ).toThrow(/cannot read the amount/);
  });

  test("a Korean diaper with an unknown kind fails", () => {
    expect(
      parse("2026-09-05 02:15 AM\n기록 종류: 기저귀 \n배변 형태: 셋다\n====================\n"),
    ).toThrow(/cannot read what was in the diaper/);
  });

  test("sleep duration that disagrees with the times fails", () => {
    expect(
      parse(
        "2026-09-05 03:00 AM ~ 2026-09-05 05:30 AM\nType: Night Sleep\n" +
          "Duration: 60 (min)\n====================\n",
      ),
    ).toThrow(/does not match/);
  });

  test("bad file name fails", () => {
    expect(() => parseExportText("export.txt", "", TZ)).toThrow(/activity_/);
  });
});

/** A zip of these files, stored, or packed with a size that the zip claims. */
function storedZip(
  files: [name: string, text: string][],
  packed?: { claimedSize?: number },
): Uint8Array {
  const encode = (text: string) => new TextEncoder().encode(text);
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const plain = encode(text);
    const nameBytes = encode(name);
    const data = packed ? new Uint8Array(deflateRawSync(plain)) : plain;
    const size = packed?.claimedSize ?? plain.length;
    const crc = crc32(plain);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(8, packed ? 8 : 0, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, size, true);
    local.setUint16(26, nameBytes.length, true);
    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(10, packed ? 8 : 0, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, data.length, true);
    central.setUint32(24, size, true);
    central.setUint16(28, nameBytes.length, true);
    central.setUint32(42, offset, true);
    locals.push(new Uint8Array(local.buffer), nameBytes, data);
    centrals.push(new Uint8Array(central.buffer), nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, files.length, true);
  eocd.setUint16(10, files.length, true);
  eocd.setUint32(
    12,
    centrals.reduce((n, part) => n + part.length, 0),
    true,
  );
  eocd.setUint32(16, offset, true);
  return new Uint8Array(Buffer.concat([...locals, ...centrals, new Uint8Array(eocd.buffer)]));
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

test("two equal records of one file both stay, and an overlap adds none", () => {
  const bottle = "2026-09-05 10:30 AM\nType: Formula\nFormula Total Amount(ml): 60 (ml)";
  const nap = "2026-09-05 11:00 AM ~ 2026-09-05 11:30 AM\nType: Daytime Sleep";
  const file = (...blocks: string[]) =>
    parseExportText("activity_Mina_202609.txt", blocks.join("\n====================\n"), TZ);
  const twice = file(bottle, bottle, nap, nap);
  const merged = mergeExports([twice, twice, file(bottle)]);
  expect(merged.map(({ kind, id }) => [kind, id])).toEqual([
    ["bottle", undefined],
    ["bottle", "repeat:2"],
    ["sleep", undefined],
  ]);
  expect(mergeExports([file(bottle), twice])).toHaveLength(3);
});

test("a food with a second line is refused, not cut", () => {
  const text = "2026-09-05 10:30 AM\nType: Baby Food\nRice: 15 (g)\nBanana: 25 (g)";
  expect(() => parseExportText("activity_Mina_202609.txt", text, TZ)).toThrow(/Banana/);
});

test("a time that no clock showed is refused, not moved", () => {
  const text = "2026-03-08 02:30 AM\nType: Pee";
  expect(() => parseExportText("activity_Mina_202603.txt", text, "America/Chicago")).toThrow(
    /no clock in America\/Chicago/,
  );
  expect(parseExportText("activity_Mina_202603.txt", text, TZ).entries).toHaveLength(1);
});

test("a date or a time that does not exist is refused", () => {
  for (const time of [
    "2026-09-05 13:00 AM",
    "2026-09-05 00:10 AM",
    "2026-09-05 01:60 AM",
    "2026-02-30 01:00 AM",
  ])
    expect(() => parseExportText("activity_Mina_202609.txt", `${time}\nType: Pee`, TZ)).toThrow(
      /no calendar or clock/,
    );
});

test("a time that came twice is marked, unless the duration says which it was", () => {
  const read = (text: string) =>
    parseExportText("activity_Mina_202611.txt", text, "America/Chicago").entries[0]!;
  const pee = read("2026-11-01 01:22 AM\nType: Pee");
  expect([pee.at, pee.source.twoMoments]).toEqual(["2026-11-01T01:22:00-05:00", true]);
  const sleep = "2026-11-01 12:30 AM ~ 2026-11-01 01:30 AM\nType: Night Sleep";
  expect(read(sleep).source.twoMoments).toBe(true);
  expect(read(`${sleep}\nDuration: 120 (min)`)).toMatchObject({
    endedAt: "2026-11-01T01:30:00-06:00",
    source: { file: "activity_Mina_202611.txt", line: 1 },
  });
  expect(read(`${sleep}\nDuration: 120 (min)`).source.twoMoments).toBeUndefined();
});

test("a block of one line is padding only if it is a date", () => {
  const read = (line: string) =>
    parseExportText("activity_Mina_202609.txt", `${line}\n====================\n`, TZ).entries;
  expect(read("2026-09-05 10:30 AM")).toEqual([]);
  expect(() => read("Type: Pee")).toThrow(ParseError);
  expect(() => read("see the next page")).toThrow(ParseError);
});

test("a sleep with a start and a duration has an end", () => {
  const text = "2026-09-05 10:30 PM\nType: Night Sleep\nDuration: 30 (min)";
  const [sleep] = parseExportText("activity_Mina_202609.txt", text, TZ).entries;
  expect(Date.parse(sleep!.endedAt!) - Date.parse(sleep!.at)).toBe(30 * 60_000);
});

test("a damaged zip is refused, also if its size is right", () => {
  const zip = storedZip([["activity_Mina_202609.txt", "2026-09-05 10:30 AM\nType: Pee"]]);
  const at = Buffer.from(zip).indexOf("10:30");
  zip[at] = "0".charCodeAt(0);
  zip[at + 1] = "9".charCodeAt(0);
  expect(() => parseBabytime("activity_Mina_202609.zip", zip, TZ)).toThrow(/damaged/);
});

test("a problem never quotes the parent, because the CLI prints it", () => {
  const block = (...lines: string[]) =>
    ["2026-09-05 02:15 AM", ...lines, "====================", ""].join("\n");
  for (const text of [
    block("Type: Swim with Kim"),
    block("Type: Pee", "Kim: Kim"),
    block("Type: Baby Food", "Kim: 1", "Kim too: 2"),
    block("Type: Bath", "Duration: Kim"),
    block("Type: Medicine", "Medicine Name: Kim", "Medicine Amount(ml): Kim"),
    block("Type: Pee", "Kim: 1", "Kim: 2"),
  ]) {
    let error: unknown;
    try {
      parseExportText("activity_Mina_202609.txt", text, TZ);
    } catch (thrown) {
      error = thrown;
    }
    expect(error).toBeInstanceOf(ParseError);
    expect((error as ParseError).problem).not.toContain("Kim");
  }
});

test("a word that every object knows is an unknown word", () => {
  for (const lines of ["Type: Breastfeeding (toString)", "기록 종류: constructor"]) {
    const text = `2026-09-05 02:15 AM\n${lines}\n====================\n`;
    expect(() => parseExportText("activity_Mina_202609.txt", text, TZ)).toThrow(ParseError);
  }
});

test("an empty line can come before a date", () => {
  const text =
    "\n2026-09-05 02:15 AM\nType: Pee\n====================\n\n2026-09-05 03:15 AM\nType: Pee\n";
  expect(parseExportText("activity_Mina_202609.txt", text, TZ).entries).toHaveLength(2);
});

test("an amount of 0 is a note, and a bottle's length is named as left out", () => {
  const parse = (...lines: string[]) =>
    parseExportText(
      "activity_Mina_202609.txt",
      ["2026-09-05 02:15 AM", ...lines, "===================="].join("\n"),
      TZ,
    ).entries[0]!;
  expect(parse("Type: Formula", "Formula Total Amount(ml): 0 (ml)")).toMatchObject({ amount: 0 });
  const milk = "Pumped Milk Total Amount(ml): 60 (ml)";
  expect(parse("Type: Pumped Milk", milk).source.hadLength).toBeUndefined();
  for (const length of ["Pumped Milk Total Time: 9 (min)", "Duration: 9 (min)"])
    expect(parse("Type: Pumped Milk", milk, length).source.hadLength).toBe(true);
  expect(() => parse("Type: Sleep", "Duration: 99999999999999 (min)")).toThrow(ParseError);
});
