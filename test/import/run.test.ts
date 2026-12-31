/** The built CLI, with the sample exports, against a made-up family. */
import { quote } from "../../src/args.ts";
import { afterAll, describe, expect, test, setDefaultTimeout } from "bun:test";
import { readFileSync, statSync } from "node:fs";
import { KEY } from "../fake.ts";
import type { BatchEntry } from "../../src/import/map.ts";
import { babiaEntry, Household, MINA, sample } from "./household.ts";

const FILE = sample("export_narababy_mina_20261003.csv");
const NARA = ["--from", "nara", FILE];
const LIST = "babia-import-nara-0d5c1f6e-4e286a41.json";
const ALL = 31;

const open: Household[] = [];
function family(): Household {
  const one = new Household();
  open.push(one);
  return one;
}
afterAll(() => open.forEach((one) => one.stop()));
// A send with no answer is tried again after a wait, and a CI machine is slow.
setDefaultTimeout(30_000);

describe.each(["node", "bun"] as const)("with %s", (runtime) => {
  test("the plan saves nothing, the import saves all, and the undo deletes all", async () => {
    const home = family();
    const own = home.add({ type: "note", at: "2026-10-01T20:00:00Z", noteKind: "general" });
    const planned = await home.run(runtime, ...NARA);
    expect(planned.code).toBe(4);
    expect(planned.out).toMatchObject({
      ok: false,
      confirmationRequired: true,
      plan: {
        app: "nara",
        baby: { id: MINA, name: "Mina" },
        toSave: { count: ALL },
        calls: 2,
        onlyInBabia: { count: 1 },
        undoList: LIST,
      },
    });
    expect(planned.out.confirm).toContain(`--from nara --baby ${MINA} --confirm ${quote(FILE)}`);
    expect(home.entries).toEqual([own]);
    expect(home.files()).toEqual([]);

    const done = await home.run(runtime, ...NARA, "--confirm");
    expect([done.code, done.out.data.saved]).toEqual([0, ALL]);
    expect(home.entries).toHaveLength(ALL + 1);
    // The file is private, and the lock is gone.
    expect(home.files()).toEqual([LIST]);
    expect(done.out.undo).toEndWith(`--undo ${LIST}`);
    expect(statSync(home.path(LIST)).mode & 0o777).toBe(0o600);

    const again = await home.run(runtime, ...NARA, "--confirm");
    expect(again.out.data).toMatchObject({ saved: 0, savedByThisImport: ALL });
    expect(home.calls("log_entries")).toHaveLength(2);

    const preview = await home.run(runtime, "--undo", LIST);
    expect([preview.code, preview.out.undo.entries]).toEqual([4, ALL]);
    expect(home.entries).toHaveLength(ALL + 1);
    const undone = await home.run(runtime, "--undo", LIST, "--confirm");
    expect(undone.out.data).toEqual({ deleted: ALL, deletedBefore: 0 });
    expect(home.entries).toEqual([own]);
    expect(home.files()).toEqual([]);
  });
});

test("a BabyTime export goes in too, with the time zone that it does not name", async () => {
  const home = family();
  const file = sample("activity_Mina_202609.txt");
  const noZone = await home.run("node", "--from", "babytime", file);
  expect([noZone.code, noZone.err.message]).toEqual([2, expect.stringContaining("--tz")]);
  const wrong = await home.run("node", "--from", "babytime", "--tz", "Seoul", file);
  expect([wrong.code, wrong.err.message]).toEqual([2, '"Seoul" is not a time zone.']);
  const args = ["--from", "babytime", "--tz", "America/Chicago", "--baby", "bean"];
  const { code, out } = await home.run(
    "node",
    ...args,
    file,
    sample("activity_Mina_202610.txt"),
    "--confirm",
  );
  expect([code, out.data.saved, home.entries.length]).toEqual([0, 11, 11]);
  expect(home.entries.find(({ type }) => type === "nursing")?.nursing?.leftMinutes).toBe(20);
});

test("a Huckleberry export goes in, and the plan names the rows that do not", async () => {
  const home = family();
  const file = sample("huckleberry_made_up.csv");
  const noZone = await home.run("node", "--from", "huckleberry", file);
  expect([noZone.code, noZone.err.message]).toEqual([2, expect.stringContaining("--tz")]);
  const args = ["--from", "huckleberry", "--tz", "America/Chicago"];
  const two = await home.run("node", ...args, file, file);
  expect([two.code, two.err.message]).toEqual([2, expect.stringContaining("one file for each")]);
  const planned = await home.run("node", ...args, file);
  expect(planned.code).toBe(4);
  const { plan, warnings } = planned.out;
  expect(plan.unread).toEqual({
    count: 2,
    entries: [
      { type: "Temp", problem: "unknown type", lines: [2] },
      expect.objectContaining({ type: "Feed", lines: [17] }),
    ],
  });
  expect(warnings[0]).toContain("does not know 2 rows");
  const done = await home.run("node", ...args, "--confirm", file);
  expect([done.code, done.out.data.saved]).toEqual([0, plan.toSave.count]);
  expect(home.entries).toHaveLength(plan.toSave.count);
  expect(done.out.data.unread).toEqual(plan.unread);
  const again = await home.run("node", ...args, "--confirm", file);
  expect(again.out.data.saved).toBe(0);
  const [list] = home.files();
  const undone = await home.run("node", "--undo", list!, "--confirm");
  expect([undone.code, home.entries]).toEqual([0, []]);
});

test("a Huckleberry row that Babia refuses stays out, and the others go in", async () => {
  const home = family();
  const [header] = readFileSync(sample("huckleberry_made_up.csv"), "utf8").split("\n");
  const rows = [
    `"Diaper","2026-10-01 12:10","","","","","Pee",""`,
    `"Sleep","2026-10-01 07:00","2026-10-01 08:00","01:00","","Crib","","${"secret ".repeat(285)}"`,
    `"Diaper","2062-10-01 12:10","","","","","Pee",""`,
  ];
  home.write("ada.csv", [header, ...rows].join("\n"));
  const args = ["--from", "huckleberry", "--tz", "America/Chicago", "ada.csv"];
  const { plan } = (await home.run("node", ...args)).out;
  expect(plan.toSave.count).toBe(1);
  expect(plan.unread.entries).toEqual([
    { type: "Sleep", problem: "Babia does not take its text", lines: [3] },
    { type: "Diaper", problem: 'the time in "Start" is in the future', lines: [4] },
  ]);
});

test("with another list nothing is there twice, and its undo has nothing to delete", async () => {
  const home = family();
  await home.run("node", ...NARA, "--confirm");
  const other = await home.run("node", ...NARA, "--undo-list", "other.json", "--confirm");
  expect(other.out.data).toMatchObject({ saved: 0, inBabiaAlready: ALL, undoList: null });
  expect(other.out.undo).toBeUndefined();
  expect(home.entries).toHaveLength(ALL);
  expect(home.files()).toEqual([LIST]);
});

test("a call that landed with no answer is sent again, and its entries are in the list", async () => {
  const home = family();
  home.silent = 2;
  const { code, out } = await home.run("node", ...NARA, "--confirm");
  expect([code, out.data.saved]).toEqual([0, ALL]);
  expect(home.entries).toHaveLength(ALL);
  expect(home.readList(LIST).saved).toHaveLength(ALL);
  const [first, second] = home.calls("log_entries");
  expect(second).toEqual(first!);
});

describe.each([true, false])("after an import that got no answer (landed: %p)", (landed) => {
  const cut = async () => {
    const home = family();
    home[landed ? "silent" : "lost"] = 3;
    const { code, err } = await home.run("node", ...NARA, "--confirm");
    expect(code).toBe(7);
    expect(err).toMatchObject({ outcomeUnknown: true, saved: 0, left: ALL, undoList: LIST });
    const sent = home.readList(LIST).unanswered.length;
    expect(sent).toBeGreaterThan(0);
    expect(home.entries).toHaveLength(landed ? sent : 0);
    return { home, sent };
  };

  test("the next run finds what is there and saves the rest", async () => {
    const { home, sent } = await cut();
    const planned = await home.run("node", ...NARA);
    expect(planned.out.plan).toMatchObject({
      toSave: { count: landed ? ALL - sent : ALL },
      inBabiaAlready: landed ? sent : 0,
    });
    const { code, out } = await home.run("node", ...NARA, "--confirm");
    expect([code, out.data.saved]).toEqual([0, landed ? ALL - sent : ALL]);
    expect(out.data.unsure?.length).toBe(landed ? sent : undefined);
    expect(home.entries).toHaveLength(ALL);
    expect(home.readList(LIST).saved).toHaveLength(out.data.saved);
    expect(home.readList(LIST).unanswered).toBeUndefined();
  });

  test("an undo names what the call can have saved, and creates nothing", async () => {
    const { home, sent } = await cut();
    const planned = await home.run("node", "--undo", LIST);
    expect(planned.out.undo).toMatchObject({ entries: 0, unanswered: sent });
    const { code, out } = await home.run("node", "--undo", LIST, "--confirm");
    expect([code, out.data.deleted]).toEqual([0, 0]);
    const ids = out.data.unsure?.map(({ entryId }: { entryId: string }) => entryId) ?? [];
    expect(ids).toEqual(home.entries.map(({ id }) => id));
    expect(out.data.notFound?.length).toBe(landed ? undefined : sent);
    expect(home.calls("log_entries")).toHaveLength(3);
    expect(home.entries).toHaveLength(landed ? sent : 0);
    expect(home.files()).toEqual(landed ? [LIST] : []);
  });
});

test("an entry that a parent changed after a call with no answer is left", async () => {
  const cut = async () => {
    const home = family();
    home.silent = 3;
    await home.run("node", ...NARA, "--confirm");
    const moved = home.entries.find(({ type }) => type === "feed")!;
    moved.at = new Date(Date.parse(moved.at) + 3 * 3_600_000).toISOString();
    return { home, moved };
  };
  const { home, moved } = await cut();
  const undone = await home.run("node", "--undo", LIST, "--confirm");
  expect(undone.out.data.notFound).toHaveLength(1);
  expect(undone.out.data.unsure.map((each: { entryId: string }) => each.entryId)).not.toContain(
    moved.id,
  );

  // An import that goes on sends it again, learns its id, and leaves it too.
  const next = await cut();
  const { out } = await next.home.run("node", ...NARA, "--confirm");
  const ids = out.data.unsure.map(({ entryId }: { entryId: string }) => entryId);
  expect(ids).toContain(next.moved.id);
  expect(next.home.entries).toHaveLength(ALL);
  expect(next.home.readList(LIST).unsure).toEqual(out.data.unsure);
  await next.home.run("node", "--undo", LIST, "--confirm");
  expect(next.home.entries.map(({ id }) => id).sort()).toEqual(ids.sort());
});

test("what a parent logged after a call that never arrived is not doubled", async () => {
  const home = family();
  home.lost = 3;
  await home.run("node", ...NARA, "--confirm");
  const [first] = home.readList(LIST).unanswered;
  const { at, amount, unit, label } = first.entry;
  const own = home.add({ type: "feed", at, amount, amountUnit: unit, label });
  await home.run("node", ...NARA, "--confirm");
  expect(home.entries).toHaveLength(ALL);
  // The import cannot know whose it is, so the undo leaves it and names it.
  const { out } = await home.run("node", "--undo", LIST, "--confirm");
  expect(out.data.unsure).toMatchObject([{ entryId: own.id }]);
  expect(home.entries).toEqual([own]);
});

test("nothing goes out again before the new plan is clear", async () => {
  const home = family();
  home.lost = 3;
  await home.run("node", ...NARA, "--confirm");
  const nap = home.add({ type: "sleep", at: "2026-09-01T00:00:00Z" });
  const { err } = await home.run("node", ...NARA, "--confirm");
  expect(err.code).toBe("in_progress");
  expect(home.entries).toEqual([nap]);
});

test("a refusal stops the import with its lines, and the next run goes on from there", async () => {
  const home = family();
  const { out } = await home.run("node", ...NARA);
  expect(out.plan.calls).toBe(2);
  // Something of the second call.
  await home.run("node", ...NARA, "--confirm");
  const last = home.calls("log_entries")[1]!.entries as { text?: string }[];
  home.entries = [];
  await home.run("node", "--undo", LIST, "--confirm");
  home.refuse = last.find(({ text }) => text)!.text;

  const { code, err } = await home.run("node", ...NARA, "--confirm");
  expect(code).toBe(5);
  expect(err.message).toContain("Nothing was saved. Entry 1 is wrong.");
  expect(err).toMatchObject({ saved: ALL - last.length, left: last.length });
  expect(err.call).toHaveLength(last.length);
  expect(err.call[0]).toMatchObject({ file: FILE.split("/").at(-1), line: expect.any(Number) });
  // Babia saved nothing of the refused call, so nothing waits for an answer.
  expect(home.readList(LIST).unanswered).toBeUndefined();
  home.refuse = undefined;
  const next = await home.run("node", ...NARA, "--confirm");
  expect(next.out.data.saved).toBe(last.length);
  expect(home.entries).toHaveLength(ALL);
});

test("an undo with no answer goes on, and skips what a parent deleted", async () => {
  const home = family();
  await home.run("node", ...NARA, "--confirm");
  home.entries.splice(3, 1);
  home.lost = 3;
  const cut = await home.run("node", "--undo", LIST, "--confirm");
  expect([cut.code, cut.err.left]).toEqual([7, ALL]);
  home.silent = 1;
  const { out } = await home.run("node", "--undo", LIST, "--confirm");
  // The first call landed, and its second send found them gone.
  expect(out.data).toEqual({ deleted: ALL - 21, deletedBefore: 1, deletedByUndoOrBefore: 20 });
  expect(home.entries).toEqual([]);
});

test("each month has its own list, so an undo of one leaves the other", async () => {
  const home = family();
  const args = ["--from", "babytime", "--tz", "America/Chicago", "--confirm"];
  await home.run("node", ...args, sample("activity_Mina_202609.txt"));
  const first = home.entries.length;
  const october = await home.run("node", ...args, sample("activity_Mina_202610.txt"));
  expect(home.files()).toHaveLength(2);
  const { code } = await home.run("node", "--undo", october.out.data.undoList, "--confirm");
  expect([code, home.entries.length]).toEqual([0, first]);
});

test("a list holds one import, also with a name of its own", async () => {
  const home = family();
  await home.run("node", ...NARA, "--undo-list", "mine.json", "--confirm");
  const [head, , ...rest] = readFileSync(FILE, "utf8").split("\n");
  const file = "export_narababy_mina_20261003.csv";
  home.write(file, [head, ...rest].join("\n"));
  const args = ["--from", "nara", file, "--undo-list", "mine.json"];
  const { code, err } = await home.run("node", ...args, "--confirm");
  expect([code, err.message]).toEqual([2, expect.stringContaining("another import")]);
  expect(home.readList("mine.json").saved).toHaveLength(ALL);
});

test("what was there before the call is never taken for the import's", async () => {
  const home = family();
  const block = (time: string) => `2026-09-05 ${time} AM\nType: Pee\n====================\n`;
  const file = "activity_Mina_202609.txt";
  home.write(file, [block("10:30"), block("10:30"), block("11:00"), block("11:00")].join(""));
  const own = ["2026-09-05T01:30:00Z", "2026-09-05T02:00:00Z"].map((at) =>
    home.add({ type: "diaper", at, diaperKind: "wet" }),
  );
  home.lost = 3;
  const args = ["--from", "babytime", "--tz", "Asia/Seoul", file, "--undo-list", LIST];
  expect((await home.run("node", ...args, "--confirm")).err.left).toBe(2);
  const { out } = await home.run("node", "--undo", LIST, "--confirm");
  expect(out.data).toMatchObject({ deleted: 0, notFound: [{}, {}] });
  expect(home.entries).toEqual(own);
});

test("what a parent changed or deleted since is named, and not written again", async () => {
  const home = family();
  await home.run("node", ...NARA, "--confirm");
  home.entries.find(({ type }) => type === "feed")!.amount! += 1;
  home.entries.pop();
  const { out } = await home.run("node", ...NARA);
  expect(out.plan).toMatchObject({
    toSave: { count: 0 },
    savedByThisImport: ALL,
    changedSince: {
      count: 2,
      entries: [
        { type: "bottle", since: expect.stringContaining("in Babia") },
        { since: "deleted, or at another time" },
      ],
    },
  });
});

test("an answer that does not name what it deleted is no answer", async () => {
  const home = family();
  await home.run("node", ...NARA, "--confirm");
  home.vague = 3;
  const { code, err } = await home.run("node", "--undo", LIST, "--confirm");
  expect([code, err.left]).toEqual([7, ALL]);
  expect(home.readList(LIST).saved).toHaveLength(ALL);
});

test("an undo deletes no more than its preview showed", async () => {
  const home = family();
  await home.run("node", ...NARA, "--confirm");
  const list = home.readList(LIST);
  home.write(LIST, JSON.stringify({ ...list, saved: list.saved.slice(0, 20) }));
  const { out } = await home.run("node", "--undo", LIST);
  expect(out.confirm).toContain(`--expect ${list.id}-20`);
  const undo = (expected: string) =>
    home.run("node", "--undo", LIST, "--expect", expected, "--confirm");
  // The import went on in the meantime, or another one has the file now.
  home.write(LIST, JSON.stringify(list));
  for (const wrong of [
    `${list.id}-Infinity`,
    `${list.id}-31-9`,
    `${list.id}-20`,
    "00000000-31",
    list.id,
    "x",
  ]) {
    const { code, err } = await undo(wrong);
    expect([code, err.message]).toEqual([2, expect.stringContaining("what the preview showed")]);
  }
  expect(home.entries).toHaveLength(ALL);
  // An undo that stopped goes on with the same command.
  home.write(LIST, JSON.stringify({ ...list, saved: list.saved.slice(0, 5) }));
  expect((await undo(`${list.id}-31`)).out.data.deleted).toBe(5);
});

test("a record that looks like one of an earlier import goes in too", async () => {
  const home = family();
  const block = (memo: string) => `2026-09-05 10:30 AM\nType: Pee\n${memo}====================\n`;
  const file = "activity_Mina_202609.txt";
  const run = () => home.run("node", "--from", "babytime", "--tz", "Asia/Seoul", file, "--confirm");
  home.write(file, block("Memo: a lot\n"));
  await run();
  home.write(file, block("") + block("Memo: a lot\n"));
  const { code, out } = await run();
  expect(code).toBe(0);
  expect(out.data).toMatchObject({ saved: 1, savedBefore: 1, inBabiaAlready: 1 });
  expect(home.entries.map(({ type }) => type).sort()).toEqual(["diaper", "diaper", "note"]);
});

test("a displaced record is matched again before it goes in", async () => {
  const home = family();
  const block = (time: string) =>
    `2026-09-05 ${time} AM\nType: Formula\nFormula Total Amount(ml): 60 (ml)\n====================\n`;
  const file = "activity_Mina_202609.txt";
  const run = () => home.run("node", "--from", "babytime", "--tz", "Asia/Seoul", file, "--confirm");
  home.write(file, block("09:00"));
  await run();
  // A parent moved it to 10:00, and logged another one there.
  home.entries[0]!.at = "2026-09-05T01:00:00Z";
  const same = { amount: 90, amountUnit: "ml", label: "Formula" };
  home.add({ type: "feed", at: "2026-09-05T01:00:30Z", ...same });
  home.write(file, block("09:00") + block("10:00"));
  const { code, out } = await run();
  expect(code).toBe(0);
  expect(out.data).toMatchObject({ differs: { count: 1 }, onlyInBabia: { count: 0 } });
  expect(home.entries).toHaveLength(2);
});

test("an entry that was there is not taken for a displaced record", async () => {
  const home = family();
  const block = (time: string) =>
    `2026-09-05 ${time} AM\nType: Formula\nFormula Total Amount(ml): 60 (ml)\n====================\n`;
  const file = "activity_Mina_202609.txt";
  const run = (list: string) =>
    home.run(
      "node",
      "--from",
      "babytime",
      "--tz",
      "Asia/Seoul",
      file,
      "--undo-list",
      list,
      "--confirm",
    );
  home.write(file, block("09:00") + block("10:00"));
  await run("first.json");
  // A parent moved the first to 10:00, and the new export has a third one there.
  home.entries[0]!.at = home.entries[1]!.at;
  home.write(file, block("09:00") + block("10:00") + block("10:00"));
  const before = home.entries.map(({ id }) => id);
  // Also if the first call gets no answer: Babia had both before it.
  home.silent = 1;
  const { code, out } = await run("second.json");
  expect(code).toBe(0);
  expect(home.entries).toHaveLength(3);
  const { saved, there } = home.readList("second.json");
  expect(out.data).toMatchObject({ saved: 1, savedBefore: 2, inBabiaAlready: 0 });
  expect(out.data.differs.count).toBe(0);
  expect(there).toEqual(expect.arrayContaining(before));
  expect(saved).toHaveLength(1);
  expect(before).not.toContain(saved[0].entryId);
});

test("a nap in progress after the export is not a part of its time", async () => {
  const home = family();
  home.add({ type: "sleep", at: "2026-11-01T00:00:00Z" });
  const { out } = await home.run("node", ...NARA);
  expect(out.plan.onlyInBabia.count).toBe(0);
});

test("an undo reads a list that waits for no answer", async () => {
  const home = family();
  await home.run("node", ...NARA, "--confirm");
  home.write(LIST, JSON.stringify({ ...home.readList(LIST), unanswered: [] }));
  const { code, out } = await home.run("node", "--undo", LIST, "--confirm");
  expect([code, out.data.deleted]).toEqual([0, ALL]);
});

test("another formula name is another import", async () => {
  const home = family();
  await home.run("node", ...NARA, "--undo-list", "mine.json", "--confirm");
  const args = [...NARA, "--undo-list", "mine.json", "--formula-label", "Oat"];
  const { code, err } = await home.run("node", ...args, "--confirm");
  expect([code, err.message]).toEqual([2, expect.stringContaining("another import")]);
});

test("equal entries are no proof that a call arrived", async () => {
  const home = family();
  home.lost = 3;
  await home.run("node", ...NARA, "--confirm");
  const feeds = home
    .readList(LIST)
    .unanswered.map(({ entry }: { entry: BatchEntry }) => entry)
    .filter(({ type }: BatchEntry) => type === "bottle")
    .slice(0, 2);
  const own = feeds.map(({ at, amount, unit, label }: Extract<BatchEntry, { type: "bottle" }>) =>
    home.add({ type: "feed", at, amount, amountUnit: unit, label }),
  );
  const { out } = await home.run("node", "--undo", LIST, "--confirm");
  expect([out.data.deleted, out.data.unsure.length]).toEqual([0, 2]);
  expect(home.entries).toEqual(own);
});

test("an answer that does not name its entries is no answer", async () => {
  const home = family();
  home.vague = 3;
  const { code, err } = await home.run("node", ...NARA, "--confirm");
  expect([code, err.outcomeUnknown]).toEqual([7, true]);
  const next = await home.run("node", ...NARA, "--confirm");
  expect(next.out.data.saved + next.out.data.unsure.length).toBe(ALL);
  expect(home.entries).toHaveLength(ALL);
});

test("a write whose answer has no data is sent again, and its ids are in the list", async () => {
  const home = family();
  home.mute = 1;
  const { code, out } = await home.run("node", ...NARA, "--confirm");
  expect([code, out.data.saved, home.entries.length]).toEqual([0, ALL, ALL]);
  expect(home.readList(LIST).saved).toHaveLength(ALL);
});

test("the undo command names the file with the key, and no other file is touched", async () => {
  const home = family();
  home.write("key", KEY);
  home.write(`${LIST}.new`, "mine");
  const { out } = await home.run("node", ...NARA, "--token-file", "key", "--confirm");
  expect(out.undo).toContain("--token-file key");
  expect(home.files().sort()).toEqual([LIST, `${LIST}.new`, "key"].sort());
});

test("a nap in progress stops the import before it saves", async () => {
  const home = family();
  const nap = home.add({ type: "sleep", at: "2026-09-01T00:00:00Z" });
  const planned = await home.run("node", ...NARA);
  expect(planned.out.plan.blocked).toMatchObject({ count: 1, entries: [{ by: nap.id }] });
  const { code, err } = await home.run("node", ...NARA, "--confirm");
  expect([code, err.code]).toEqual([5, "in_progress"]);
  expect(home.entries).toEqual([nap]);
  expect(home.files()).toEqual([]);
});

describe("nothing is sent", () => {
  const refused = async (home: Household, ...args: string[]) => {
    const { code, err } = await home.run("node", ...args);
    expect(code).toBe(2);
    expect(home.calls("log_entries")).toEqual([]);
    expect(home.calls("delete_entries")).toEqual([]);
    return `${err.message} ${err.remediation}`;
  };

  test("for a Huckleberry export with no row that the reader knows, and it names them", async () => {
    const home = family();
    const [header, ...rows] = readFileSync(sample("huckleberry_made_up.csv"), "utf8").split("\n");
    // More than the 50 entries that the other lists of a plan stop at.
    const unknown = Array.from({ length: 60 }, () => rows[0]);
    const other = `"Growth","2026-10-03 09:30","","","13 stone","","",""`;
    home.write("unknown.csv", [header, other, ...unknown].join("\n"));
    const args = ["--from", "huckleberry", "--tz", "America/Chicago", "unknown.csv"];
    expect(await refused(home, ...args)).toContain("line 2, Growth: cannot read");
    const { err } = await home.run("node", ...args);
    expect(err.unread).toMatchObject({
      count: 61,
      entries: [
        { type: "Growth", lines: [2] },
        { type: "Temp", lines: unknown.map((_, i) => i + 3) },
      ],
    });
  });

  test("for a line that the reader does not know", async () => {
    const home = family();
    home.write(
      "activity_Mina_202609.txt",
      "2026-09-05 10:30 AM\nType: Moon walk\n====================\n",
    );
    const args = [
      "--from",
      "babytime",
      "--tz",
      "Asia/Seoul",
      "activity_Mina_202609.txt",
      "--confirm",
    ];
    expect(await refused(home, ...args)).toMatch(/activity_Mina_202609\.txt, line [12]/);
  });

  test("for an entry in the future, which is a wrong time zone or a wrong clock", async () => {
    const home = family();
    const year = new Date().getUTCFullYear() + 1;
    const text = `${year}-09-05 10:30 AM\nType: Pee\n====================\n`;
    home.write("activity_Mina_202609.txt", text);
    const args = ["--from", "babytime", "--tz", "Asia/Seoul", "activity_Mina_202609.txt"];
    expect(await refused(home, ...args, "--confirm")).toMatch(/line 1: .*in the future/);
  });

  test("for a baby that is not clear", async () => {
    const home = family();
    home.babies.push({ id: "0d5c1f6e-0000-4000-8000-000000000002", name: "Ada", aliases: [] });
    expect(await refused(home, ...NARA, "--confirm")).toContain("2 babies: Mina, Ada");
    expect(await refused(home, ...NARA, "--baby", "Zoe")).toContain('have the name "Zoe"');
  });

  test("for flags that do not go together", async () => {
    const home = family();
    expect(await refused(home, "--from", "otherapp", "a.csv")).toContain("--stdin");
    expect(await refused(home, "--from", "nara")).toContain("There is no export file.");
    expect(await refused(home, ...NARA, "--tz", "Asia/Seoul")).toContain("its own time zone");
    expect(await refused(home, ...NARA, FILE)).toContain("one file");
    expect(await refused(home, "--undo", LIST, FILE)).toContain("only the file");
    expect(await refused(home, "--undo", LIST)).toContain("There is no file");
    expect(await refused(home, ...NARA, "--stdin")).toContain("--stdin");
  });

  test("with the list of another baby, a broken list, or a list in use", async () => {
    const home = family();
    const list = {
      version: 1,
      saved: [{ key: "k", entryId: "e", at: "2026-10-01T00:00:00Z", type: "nap" }],
    };
    home.write(LIST, JSON.stringify({ ...list, babyId: "another", id: "i", export: "e" }));
    expect(await refused(home, ...NARA, "--confirm")).toContain("another baby");
    expect(await refused(home, "--undo", LIST, "--confirm")).toContain("not in the family");
    home.write(LIST, "{}");
    expect(await refused(home, ...NARA)).toContain("not the list of an import");
    home.write(`${LIST}.lock`, String(process.pid));
    expect(await refused(home, ...NARA, "--confirm")).toContain("Another run is using");
    expect(home.files().sort()).toEqual([LIST, `${LIST}.lock`]);
  });
});

test("a long log is read to its end", async () => {
  const home = family();
  const start = Date.parse("2026-10-01T15:00:00Z");
  for (let i = 0; i < 450; i++)
    home.entries.push(
      babiaEntry({
        id: home.id(),
        type: "diaper",
        at: new Date(start + i * 20_000).toISOString(),
        diaperKind: "wet",
      }),
    );
  const { out } = await home.run("node", ...NARA);
  expect([out.plan.onlyInBabia.count, out.plan.inBabiaAlready]).toEqual([450, 0]);
  expect(out.plan.onlyInBabia.entries).toHaveLength(50);
});

test("an empty flag is refused, not left out", async () => {
  const home = family();
  for (const flag of ["--undo-list", "--tz", "--baby", "--undo"]) {
    const { code, err } = await home.run("node", ...NARA, flag, "", "--confirm");
    expect([code, err.message]).toEqual([2, `${flag} is empty.`]);
  }
  expect(home.files()).toEqual([]);
});
