import { expect, test } from "bun:test";
import { parseHuckleberryText } from "../../src/import/huckleberry.ts";
import { mapEntries } from "../../src/import/map.ts";
import type * as Shared from "../../src/import/shared.ts";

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
