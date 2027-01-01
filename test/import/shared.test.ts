import { expect, test } from "bun:test";
import { parseHuckleberryText } from "../../src/import/huckleberry.ts";
import { mapEntries } from "../../src/import/map.ts";
import { parseCsv } from "../../src/import/nara.ts";
import type * as Shared from "../../src/import/shared.ts";
import { storedZip } from "./zip.ts";

/** What the npm package has under `/import`, through the package's own name. */
const { ExportError, groupUnread, ParseError, planImport, readExports, ...shared } = (await import(
  "@shinypebbletech/babia/import" as string
)) as typeof Shared;

const FIXTURES = `${import.meta.dir}/../fixtures`;
const name = "huckleberry_made_up.csv";
const bytes = await Bun.file(`${FIXTURES}/${name}`).bytes();
const timeZone = "America/Chicago";
const problemOf = () => undefined;
const reasonOf = (read: () => unknown) => {
  try {
    read();
  } catch (error) {
    return error instanceof ExportError ? error.reason : error;
  }
};

test("the package makes the same keys as the command line", () => {
  const { entries, unread, nameInExport } = readExports("huckleberry", [{ name, bytes }], {
    timeZone,
    problemOf,
  });
  const options = { app: "huckleberry", babyId: "b" } as const;
  const { items } = shared.mapEntries(entries, options);
  const text = new TextDecoder().decode(bytes);
  const direct = parseHuckleberryText(name, text, timeZone, problemOf);
  expect(new Set(items.map(({ key }) => key))).toEqual(
    new Set(mapEntries(direct.entries, options).items.map(({ key }) => key)).add(
      items.find(({ source }) => source.id === "repeat:2")!.key,
    ),
  );
  expect(nameInExport).toBe("");
  expect(groupUnread(unread).count).toBe(2);
  const { actions } = planImport(items, [], new Map(), entries[0]!.at, entries.at(-1)!.at);
  expect(actions.every(({ action }) => action === "create")).toBe(true);
});

test("only BabyTime takes more than one file, because two files can be two children", () => {
  const two = [
    { name: "ada.csv", bytes },
    { name: "ben.csv", bytes },
  ];
  const options = { timeZone, problemOf };
  expect(reasonOf(() => readExports("huckleberry", two, options))).toBe("many-files");
  expect(reasonOf(() => readExports("nara", two, options))).toBe("many-files");
  // It gets as far as the files, which are no BabyTime exports.
  expect(reasonOf(() => readExports("babytime", two, options))).toBeInstanceOf(ParseError);
});

test("no more text than the program takes, and a zip counts what is in it", () => {
  const file = "activity_Mina_202609.txt";
  const text = "2026-09-05 10:30 AM\nType: Bath\n====================\n";
  const read = (files: { name: string; bytes: Uint8Array }[], maxText?: number) =>
    reasonOf(() => readExports("babytime", files, { timeZone, problemOf, maxText }));
  const plain = { name: file, bytes: new TextEncoder().encode(text) };
  const packed = (size = text.length) => {
    // Two counts of the files in a zip can differ. Only the reader's own may matter.
    const zip = storedZip([
      ["photo.jpg", "x".repeat(size)],
      [file, text],
    ]);
    zip.fill(0, zip.length - 22 + 8, zip.length - 22 + 10);
    return { name: "a.zip", bytes: zip };
  };
  expect(read([plain], text.length)).toBeUndefined();
  expect(read([plain], text.length - 1)).toBe("too-large");
  expect(read([packed(9_000)], text.length)).toBeUndefined();
  expect(read([packed()], text.length - 1)).toBe("too-large");
  // All files together, and no limit if the program names none.
  expect(read([plain, packed()], 2 * text.length)).toBeUndefined();
  expect(read([plain, packed()], 2 * text.length - 1)).toBe("too-large");
  expect(read([plain, packed()])).toBeUndefined();
});

test("no more records of one minute than the program takes", () => {
  const read = (rows: number[], maxInMinute?: number) => {
    const text = [
      "Type,Start,End,Duration,Start Condition,Start Location,End Condition,Notes",
      ...rows.map((minute, i) => `Diaper,2026-09-05 10:${minute},,,,,Pee,note ${i}`),
    ].join("\n");
    const files = [{ name, bytes: new TextEncoder().encode(text) }];
    return reasonOf(() => readExports("huckleberry", files, { timeZone, problemOf, maxInMinute }));
  };
  expect(read([30, 30, 31, 31], 2)).toBeUndefined();
  expect(read([30, 31, 30, 30], 2)).toBe("too-large");
  expect(read([30, 30, 30])).toBeUndefined();
});

test("a zone in any case, but not with a letter that only looks like one of its own", () => {
  const read = (zone: string) =>
    reasonOf(() => readExports("huckleberry", [{ name, bytes }], { timeZone: zone, problemOf }));
  expect(read("America/New_York")).toBeUndefined();
  expect(read("america/new_york")).toBeUndefined();
  expect(read(`America/New_Yor${String.fromCharCode(0x212a)}`)).toBe("time-zone");
});

test("no more rows of a CSV file than the program takes", () => {
  const read = (maxRows?: number) =>
    reasonOf(() => readExports("huckleberry", [{ name, bytes }], { timeZone, problemOf, maxRows }));
  const rows = parseCsv(name, new TextDecoder().decode(bytes)).length - 1;
  expect(read(rows)).toBeUndefined();
  expect(read(rows - 1)).toBe("too-large");
  expect(read()).toBeUndefined();
});

test("a file that is no import says why, and not in words for a person", async () => {
  const files = [{ name, bytes }];
  expect(reasonOf(() => readExports("huckleberry", files, { problemOf }))).toBe("time-zone");
  expect(reasonOf(() => readExports("nara", files, { problemOf }))).toBeInstanceOf(ParseError);
  const [header] = new TextDecoder().decode(bytes).split("\n");
  const empty = [{ name, bytes: new TextEncoder().encode(header) }];
  expect(reasonOf(() => readExports("huckleberry", empty, { timeZone, problemOf }))).toBe(
    "no-entries",
  );
});
