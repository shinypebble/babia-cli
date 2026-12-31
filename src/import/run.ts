/**
 * Import the export of another app, or undo an import.
 *
 * - Nothing is written before `--confirm`.
 * - Each call saves all its entries or none, and each entry has a key from its
 *   record, so a call with no answer is sent again at once and saves nothing
 *   twice. A later run looks first at what is in Babia, and makes a new plan.
 * - The ids of the saved entries go to a private file after each call. An undo
 *   deletes those, and no other entry.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { listAll, noData, patiently } from "../calls.ts";
import { callTool } from "../client.ts";
import { TOOLS } from "../commands.ts";
import { CliError, EXIT, type Unread, unreadLines, usage } from "../errors.ts";
import { problems } from "../validate.ts";
import { mergeExports, parseBabytime } from "./babytime.ts";
import { APPS, confirmingImport, importCommand, type ImportOptions } from "./flags.ts";
import { type BatchEntry, type ImportItem, type Mapped, mapEntries } from "./map.ts";
import { dropRepeats, parseNaraText, splitMixed } from "./nara.ts";
import { parseHuckleberryText } from "./huckleberry.ts";
import { ParseError } from "./parse-error.ts";
import {
  type BabiaEntry,
  batches,
  idsBeside,
  isAsSent,
  lastMoment,
  MAX_BATCH,
  type Plan,
  planImport,
} from "./plan.ts";
import { assertTimeZone } from "./timezone.ts";
import type { NeutralEntry, ParsedExport, UnreadRow } from "./types.ts";
import { type SavedRecord, type SentItem, UndoList } from "./undo-list.ts";

/** What the command prints, and its exit code. */
export interface Outcome {
  json: Record<string, unknown>;
  text: string;
  exitCode: number;
}

/** Times that one call is sent when its outcome is not known. Each write here is safe to repeat. */
const TRIES = 3;
/** The entries that a plan names one by one. The counts are always whole. */
const NAMED = 50;
/** Babia takes an entry up to five minutes ahead of its own clock. */
const AHEAD_MS = 5 * 60_000;

type Call = (name: string, input: Record<string, unknown>) => Promise<unknown>;

const caller =
  (token: string): Call =>
  async (name, input) => {
    const { readOnly } = TOOLS.find((tool) => tool.name === name)!;
    const { data } = await patiently(() => callTool(name, input, { token, readOnly }));
    // A write with no data in its answer can have saved all the same.
    if (data === null) throw readOnly ? noData() : unanswered(noData());
    return data;
  };

const isUnknown = (error: unknown): error is CliError =>
  error instanceof CliError && error.details.outcomeUnknown === true;

/** Send a write again if it got no answer. `resent` says that an earlier send can have landed. */
async function repeatedly<T>(send: () => Promise<T>): Promise<{ answer: T; resent: boolean }> {
  for (let attempt = 1; ; attempt++) {
    try {
      return { answer: await send(), resent: attempt > 1 };
    } catch (error) {
      // After a send with no answer, a refusal of the next one does not say that nothing landed.
      if (!isUnknown(error)) throw attempt > 1 ? unanswered(error) : error;
      if (attempt >= TRIES) throw error;
      await new Promise((done) => setTimeout(done, attempt * 500));
    }
  }
}

function unanswered(error: unknown): unknown {
  if (!(error instanceof CliError)) return error;
  const { exitCode, code, message, remediation, details } = error;
  return new CliError(exitCode, code, message, remediation, { ...details, outcomeUnknown: true });
}

/** "bottle 3, nap 2" as an object, most first. */
function counts(names: string[]): Record<string, number> {
  const by = new Map<string, number>();
  for (const name of names) by.set(name, (by.get(name) ?? 0) + 1);
  return Object.fromEntries([...by].sort((a, b) => b[1] - a[1]));
}
const list = (some: Record<string, number>) =>
  Object.entries(some)
    .map(([name, count]) => `${name} ${count}`)
    .join(", ") || "none";
const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const nameOf = (entry: BatchEntry) =>
  entry.type === "note" ? `${entry.note_kind} note` : entry.type;
const BABIA_NAMES: Record<string, string> = { feed: "bottle", sleep: "nap" };
const nameInBabia = ({ type, noteKind }: BabiaEntry) =>
  type !== "note"
    ? (BABIA_NAMES[type] ?? type)
    : noteKind === "weight"
      ? "weight"
      : `${noteKind ?? "general"} note`;

const REPORT =
  "Report each `type` and `problem` in `unread` at https://github.com/shinypebble/babia-cli/issues, never the row or the file.";

interface Records {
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

function readFiles({ from, files, tz, dropRepeats: drop }: ImportOptions): Records {
  if (tz)
    try {
      assertTimeZone(tz);
    } catch {
      throw usage(`"${tz}" is not a time zone.`, "Use a name such as Asia/Seoul.");
    }
  const parsed = files.map((path): ParsedExport => {
    let bytes: Uint8Array;
    try {
      bytes = readFileSync(path);
    } catch (error) {
      throw usage(
        `The file ${path} cannot be read (${(error as NodeJS.ErrnoException).code}).`,
        "Name an export that is on this computer.",
      );
    }
    const name = basename(path);
    try {
      if (from === "babytime") return parseBabytime(name, bytes, tz!);
      const text = Buffer.from(bytes).toString("utf8");
      return from === "nara"
        ? parseNaraText(name, text)
        : parseHuckleberryText(name, text, tz!, problemOf);
    } catch (error) {
      if (!(error instanceof ParseError)) throw error;
      const { file, line, problem } = error;
      throw usage(
        `Nothing was sent. The reader for ${APPS[from!]} does not know ${file}, line ${line}: ${problem}.`,
        "It never guesses. Report the problem at https://github.com/shinypebble/babia-cli/issues, without the file, its name, and the parent's words. Or read the export yourself and send its entries with `babia entry import --stdin`.",
        { file, line },
      );
    }
  });
  const names = [...new Set(parsed.map(({ babyName }) => babyName))];
  if (names.length > 1)
    throw usage(
      `The files are for ${names.length} babies.`,
      "Run the command one time for each baby.",
    );
  const merged = mergeExports(parsed);
  const single = dropRepeats(merged);
  const records = drop ? single : merged;
  const entries = splitMixed(records);
  const unread = parsed.flatMap((each) => each.unread ?? []);
  if (!entries.length)
    throw usage(
      unread.length
        ? `The reader for ${APPS[from!]} knows none of the ${unread.length} rows. The first is line ${unread[0]!.line}, ${unread[0]!.type}: ${unread[0]!.problem}.`
        : "The files hold no entries.",
      unread.length ? REPORT : "Ask the parent for the export.",
      unread.length ? { unread: grouped(unread) } : undefined,
    );
  return {
    nameInExport: names[0]!,
    entries,
    sameTwice: parsed.reduce((sum, { entries: { length } }) => sum + length, 0) - merged.length,
    repeats: merged.length - single.length,
    split: entries.length - records.length,
    unread,
  };
}

/** An entry as `log_entries` takes it. */
const toSend = (babyId: string, { key, entry }: SentItem) => ({
  ...entry,
  baby: babyId,
  idempotency_key: key,
});

const ENTRY_SCHEMA = TOOLS.find(({ name }) => name === "log_entries")!.inputSchema.properties!
  .entries!.items!;
const DAY_MS = 24 * 60 * 60_000;

/** Why Babia refuses an entry, by the names of its fields and without their values. */
function problemOf(entry: BatchEntry): string | undefined {
  // A time less than two days ahead can come from a wrong --tz. That is wrong for
  // every row, so `refuseWrong` stops the import.
  if (lastMoment(entry) > Date.now() + 2 * DAY_MS) return "a time in the future";
  const wrong = problems(ENTRY_SCHEMA, entry).map((each) => /^([a-z_]+):/.exec(each)?.[1]);
  return wrong.length
    ? `Babia does not take its ${[...new Set(wrong.map((field) => field ?? "values"))].join(", ")}`
    : undefined;
}

/** Refuse now what Babia would refuse in the middle of the import. */
function refuseWrong({ items }: Mapped, babyId: string): void {
  const latest = Date.now() + AHEAD_MS;
  const wrong = items.flatMap((item) => {
    const { file, line } = item.source.source;
    const found = problems(ENTRY_SCHEMA, toSend(babyId, item));
    if (lastMoment(item.entry) > latest)
      found.push(`${item.entry.at} is in the future. Is the time zone correct?`);
    return found.length ? [{ file, line, problems: found }] : [];
  });
  if (!wrong.length) return;
  const [first] = wrong;
  throw usage(
    `Nothing was sent. Babia does not take ${plural(wrong.length, "entry", "entries")} of the export. The first is ${first!.file}, line ${first!.line}: ${first!.problems.join(" ")}`,
    "Ask the parent what to do with them. You can send a corrected copy with `babia entry import --stdin`.",
    { wrong: wrong.slice(0, NAMED) },
  );
}

interface Baby {
  id: string;
  name: string;
  aliases?: string[];
}
interface Household {
  babies: Baby[];
  preferences?: { feedLabel?: string; bottleUnit?: string; timeZone?: string | null };
}

function findBaby({ babies }: Household, given: string | undefined, nameInExport: string): Baby {
  const plain = (name: string) => name.normalize("NFC").trim().toLowerCase();
  if (given === undefined && babies.length === 1) return babies[0]!;
  const names = babies.map(({ name }) => name).join(", ") || "none";
  if (given === undefined)
    throw usage(
      `The family has ${babies.length} babies: ${names}. ${nameInExport ? `The export is for "${nameInExport}".` : "The export does not name its baby, so ask the parent."}`,
      "Add --baby with the name in Babia. If the baby is not there, add the baby first with `babia baby add`.",
    );
  const found = babies.filter(({ id, name, aliases = [] }) =>
    [id, name, ...aliases].some((each) => plain(each) === plain(given)),
  );
  if (found.length !== 1)
    throw usage(
      `${found.length} babies have the name "${given}". The family has: ${names}.`,
      "Give --baby a name that only one baby has, or the id from `babia baby list`.",
    );
  return found[0]!;
}

/** What Babia has in the time of the export, and what is in progress now, however old. */
async function readBabia(
  call: Call,
  token: string,
  babyId: string,
  /** Every time that must be in the range. */
  ats: string[],
): Promise<BabiaEntry[]> {
  const times = ats.map((at) => Date.parse(at));
  const [first, last] = [
    times.reduce((a, b) => Math.min(a, b)),
    times.reduce((a, b) => Math.max(a, b)),
  ];
  // Whole minutes, because a parent's entry can be some seconds before the export's.
  const start = new Date(Math.floor(first / 60_000) * 60_000).toISOString();
  // The list looks up to `end`, so a minute more takes in the last entry.
  const range = await listAll(
    { baby: babyId, start, end: new Date(last + 60_000).toISOString() },
    token,
  );
  // A range that reaches now also lists each nap and nursing feed in progress.
  const now = (await call("recent_entries", { baby: babyId, hours: 1 })) as {
    entries?: BabiaEntry[];
  };
  const found = new Map((range.entries as BabiaEntry[]).map((entry) => [entry.id, entry]));
  for (const entry of now.entries ?? [])
    if ((entry.type === "sleep" && !entry.endedAt) || entry.nursing?.running)
      found.set(entry.id, entry);
  return [...found.values()];
}

/** The first of a long list, with its length. */
const named = <T>(all: T[]) => ({
  count: all.length,
  entries: all.slice(0, NAMED),
  ...(all.length > NAMED ? { more: true } : {}),
});

/** Every line, because a parent needs each one to add its row by hand. */
function grouped(unread: UnreadRow[]): Unread {
  const entries = new Map<string, Unread["entries"][number]>();
  for (const { line, type, problem } of unread) {
    const key = JSON.stringify([type, problem]);
    const group = entries.get(key) ?? { type, problem, lines: [] };
    group.lines.push(line);
    entries.set(key, group);
  }
  return { count: unread.length, entries: [...entries.values()] };
}

type Skip = Extract<Plan["actions"][number], { action: "skip" }>;

const differing = (skips: Skip[]) =>
  named(
    skips.flatMap(({ item, existingId, differs }) =>
      differs ? [{ at: item.entry.at, type: nameOf(item.entry), id: existingId, differs }] : [],
    ),
  );

const unmatched = (entries: BabiaEntry[]) =>
  named(entries.map((entry) => ({ at: entry.at, type: nameInBabia(entry), id: entry.id })));

function describePlan(records: Records, mapped: Mapped, plan: Plan) {
  const { entries } = records;
  const of = (action: Plan["actions"][number]["action"]) =>
    plan.actions.filter((each) => each.action === action);
  const create = of("create").map(({ item }) => item);
  const skipped = plan.actions.filter((each) => each.action === "skip");
  const photos = entries.filter(({ photo }) => photo).length;
  const longBottles = entries.filter(
    (e) => e.kind === "bottle" && (e.endedAt || e.source.hadLength),
  ).length;
  return {
    records: entries.length,
    from: entries[0]!.at,
    to: entries.at(-1)!.at,
    toSave: { count: create.length, types: counts(create.map(({ entry }) => nameOf(entry))) },
    calls: batches(create).length,
    savedByThisImport: of("imported").length,
    changedSince: named(
      of("imported").flatMap((each) =>
        each.action === "imported" && each.since
          ? [
              {
                at: each.item.entry.at,
                type: nameOf(each.item.entry),
                id: each.existingId,
                since: each.since,
              },
            ]
          : [],
      ),
    ),
    inBabiaAlready: skipped.length,
    differs: differing(skipped),
    onlyInBabia: unmatched(plan.onlyInBabia),
    notMoved: {
      ...counts(mapped.unsupported.map(({ source: { kind }, reason }) => `${kind}: ${reason}`)),
      ...(longBottles ? { "ends of bottles: Babia keeps when a bottle began": longBottles } : {}),
      ...(photos ? { "photos: Babia's entries hold no photos": photos } : {}),
    },
    unread: grouped(records.unread),
    sameTwice: records.sameTwice,
    repeats: records.repeats,
    unclearTimes: named(
      entries
        .filter(({ source }) => source.twoMoments)
        .map(({ at, kind, source: { file, line } }) => ({ at, type: kind, file, line })),
    ),
    split: records.split,
    blocked: named(
      plan.blocked.map(({ item, by }) => ({
        at: item.entry.at,
        type: nameOf(item.entry),
        by: by.id,
        since: by.at,
      })),
    ),
  };
}

type Described = ReturnType<typeof describePlan>;

const unreadText = (unread: Described["unread"]): string[] =>
  unread.count
    ? [
        `Rows that the reader does not know, so not moved: ${unread.count}`,
        ...unreadLines(unread).map((each) => `  ${each}`),
      ]
    : [];

function planText(plan: Described, dropped: boolean): string[] {
  const { differs, onlyInBabia, notMoved, unread, repeats, split, blocked } = plan;
  return [
    `Records: ${plan.records}, ${plan.from} to ${plan.to}`,
    `To save: ${plan.toSave.count} in ${plural(plan.calls, "call", "calls")} (${list(plan.toSave.types)})`,
    `Saved by this import before: ${plan.savedByThisImport}, and ${plan.changedSince.count} of them changed since`,
    `In Babia already, so skipped: ${plan.inBabiaAlready}, and ${differs.count} of them differ`,
    ...differs.entries.map((each) => `  ${each.at} ${each.type}: ${each.differs}`),
    `Only in Babia in that time: ${onlyInBabia.count}`,
    `Not moved: ${list(notMoved)}`,
    ...unreadText(unread),
    ...(repeats
      ? [
          `The same bottle or diaper twice in a minute: ${repeats}, ${dropped ? "left out" : "kept"}`,
        ]
      : []),
    ...(split ? [`Bottles of two milks, saved as two bottles each: ${split}`] : []),
    ...(blocked.count ? [`Babia would refuse ${blocked.count}, because of one in progress`] : []),
  ];
}

/** What a person must know before they say yes. */
function warnings(plan: Described, dropped: boolean, household: Household): string[] {
  const usual = household.preferences?.feedLabel ?? "Formula";
  return [
    plan.unread.count
      ? `The reader does not know ${plural(plan.unread.count, "row", "rows")} of the export, and leaves them out. Tell the parent. ${REPORT} The parent can add those by hand, or run the same import again after a version that knows them.`
      : "",
    plan.differs.count
      ? "Some entries are in Babia with other details. The import leaves those as they are."
      : "",
    plan.changedSince.count
      ? "Some entries of this import were changed or deleted in Babia since. The import leaves them so, and an undo deletes the changed ones too."
      : "",
    plan.repeats && !dropped
      ? `${plural(plan.repeats, "bottle or diaper is", "bottles or diapers are")} in the export twice in one minute. Ask the parent, and add --drop-repeats to keep one of each.`
      : "",
    plan.unclearTimes.count
      ? `${plural(plan.unclearTimes.count, "record has a time", "records have a time")} that came twice that night, because the clocks went back. The import takes the first. Ask the parent, and correct an entry in Babia if it was the second.`
      : "",
    plan.onlyInBabia.count
      ? "Babia has entries in this time that the export does not have. If the parent logged in both apps, look for the same event some minutes apart."
      : "",
    plan.toSave.types.bottle && usual !== "Formula"
      ? `The family's usual formula in Babia is "${usual}". Formula with no name in the export gets the name "Formula", or the one in --formula-label.`
      : "",
    plan.toSave.types.nursing
      ? "The first nursing feed turns on Nursing in the Babia app, if it is off."
      : "",
    plan.calls > 50
      ? `To save, the import needs ${plan.calls} calls of the 500 that a key has in a day, and it waits for the minute limit by itself.`
      : "",
  ].filter(Boolean);
}

/** Whether Babia's answer says what became of one entry. */
const isAnswer = (value: unknown) => {
  const { id, alreadySaved } = (value ?? {}) as { id?: unknown; alreadySaved?: unknown };
  return typeof id === "string" && id !== "" && typeof alreadySaved === "boolean";
};

/** One batch: the list names it before it goes out, and has its ids after it. */
async function saveBatch(
  call: Call,
  undo: UndoList,
  batch: SentItem[],
  /** The ids that Babia had before this run, and those that a run before it noted. */
  had: { now: Set<string>; earlier: Set<string> },
): Promise<{ saved: number; others: number; before: string[] }> {
  const { content } = undo;
  const keys = new Set(batch.map(({ key }) => key));
  const others = (content.unanswered ?? []).filter(({ key }) => !keys.has(key));
  // Sent by a run before this one, with no answer.
  const tried = (content.unanswered ?? []).filter(({ key }) => keys.has(key));
  undo.settle([...others, ...batch.map(({ key, entry }) => ({ key, entry }))]);
  undo.save();
  let sent: Awaited<ReturnType<typeof repeatedly<(BabiaEntry & { alreadySaved: boolean })[]>>>;
  try {
    sent = await repeatedly(async () => {
      const { entries } = (await call("log_entries", {
        entries: batch.map((item) => toSend(content.babyId, item)),
      })) as { entries?: (BabiaEntry & { alreadySaved: boolean })[] };
      if (entries?.length !== batch.length || !entries.every(isAnswer)) throw unanswered(noData());
      return entries;
    });
  } catch (error) {
    // Babia saved nothing of a call that it refused at its first send.
    if (error instanceof CliError && !isUnknown(error)) {
      undo.settle([...others, ...tried]);
      undo.save();
    }
    throw error;
  }
  // An entry that Babia had before this call was first sent is not this
  // import's: a parent can have changed it since, and an undo would delete it.
  // After a send with no answer, nobody can say which send made an entry, so
  // one that is not as it was sent is only named.
  // `before` has the ids that Babia had, and `others` counts those of another list.
  const result = { saved: 0, others: 0, before: [] as string[] };
  for (const [i, { key, entry }] of batch.entries()) {
    const there = sent.answer[i]!;
    const record: SavedRecord = { key, entryId: there.id, at: entry.at, type: entry.type };
    const resent = sent.resent || tried.some((each) => each.key === key);
    // Its key says that it is this record, and it was not there before. Only a
    // second import of the same export at the same moment can have made it too.
    const mine =
      !there.alreadySaved ||
      (resent &&
        there.babyId === content.babyId &&
        !content.there?.includes(there.id) &&
        !had.now.has(there.id) &&
        isAsSent(entry, there));
    // An entry that a run before this one sent can be in Babia since then.
    const sentBefore = tried.some((each) => each.key === key);
    const known = !resent || (sentBefore ? had.earlier : had.now).has(there.id);
    if (mine) content.saved.push(record);
    else if (!known && !content.unsure?.some(({ entryId }) => entryId === there.id))
      (content.unsure ??= []).push(record);
    if (mine) result.saved++;
    else result.before.push(there.id);
    if (!mine && known) result.others++;
  }
  undo.settle(others);
  undo.save();
  return result;
}

/** The same error, with what is saved and how to go on. */
function stopped(
  error: unknown,
  { batch, saved, left, path }: { batch: ImportItem[]; saved: number; left: number; path: string },
): unknown {
  if (!(error instanceof CliError)) return error;
  const { exitCode, code, details } = error;
  const again = "Run the same command again. It goes on from here, and saves nothing twice.";
  const wait = details.retryAfter ? ` Wait ${details.retryAfter} seconds before that.` : "";
  return new CliError(
    exitCode,
    code,
    `${error.message}\nThe import stopped. ${
      isUnknown(error)
        ? `${plural(saved, "entry is", "entries are")} saved for sure. The last call had ${batch.length}, and nobody knows yet if Babia saved them. ${left - batch.length} did not go out.`
        : `${plural(saved, "entry is", "entries are")} saved, and ${left} ${left === 1 ? "is" : "are"} left.`
    }`,
    exitCode === EXIT.refused
      ? "Read the message. Babia counts from 1 in each call, and `call` names the lines of the export in that order. Correct the reason, or ask the parent, and run the same command again."
      : exitCode === EXIT.auth
        ? error.remediation
        : `${again}${wait}`,
    {
      ...details,
      saved,
      left,
      undoList: path,
      call: batch.map(({ source: { source }, entry }) => ({ ...source, at: entry.at })),
    },
  );
}

const command = "entry import";

export async function importExport(
  options: ImportOptions,
  token: string,
  refuseKeys: (input: unknown) => void,
): Promise<Outcome> {
  const records = readFiles(options);
  refuseKeys(records.entries);
  const call = caller(token);
  const household = (await call("list_babies", {})) as Household;
  const baby = findBaby(household, options.baby, records.nameInExport);
  const app = options.from!;
  const mapped = mapEntries(records.entries, {
    app,
    babyId: baby.id,
    ...(options.formulaLabel ? { formulaLabel: options.formulaLabel } : {}),
  });
  refuseWrong(mapped, baby.id);

  // A name for this export only, and the same one each time that it is read: an
  // undo must not delete what an import of another export saved.
  const keys = mapped.items.map(({ key }) => key).sort();
  const print = createHash("sha256")
    .update(JSON.stringify([keys, options.formulaLabel ?? null]))
    .digest("hex")
    .slice(0, 8);
  const path = options.undoList ?? `babia-import-${app}-${baby.id.slice(0, 8)}-${print}.json`;
  const write = options.confirm && !options.dryRun;
  if (write) UndoList.lock(path);
  const undo = UndoList.read(path) ?? UndoList.empty(path, baby.id, print);
  const { content } = undo;
  if (content.babyId !== baby.id)
    throw usage(`${path} is the list of another baby.`, "Name another file with --undo-list.");
  if (content.export !== print)
    throw usage(
      `${path} is the list of another import. An undo of it would delete both.`,
      "Name another file with --undo-list, or use the same export files and flags as before.",
    );

  const ats = records.entries.flatMap(({ at, endedAt = at }) => [at, endedAt]);
  const existing = await readBabia(call, token, baby.id, ats);
  if (undo.findUnsure(existing) && write) undo.save();
  const imported = new Map(content.saved.map(({ key, entryId }) => [key, entryId]));
  const until = ats.reduce((a, b) => (Date.parse(a) > Date.parse(b) ? a : b));
  const plan = planImport(mapped.items, existing, imported, records.entries[0]!.at, until);
  const described = describePlan(records, mapped, plan);
  const head = {
    app,
    baby: { id: baby.id, name: baby.name },
    nameInExport: records.nameInExport,
    ...described,
    undoList: path,
  };
  const notes = warnings(described, options.dropRepeats, household);

  if (!write) {
    // The baby that the plan is for, also if a name changes before the yes.
    const confirm = confirmingImport({ ...options, baby: baby.id });
    const unsure = content.unsure?.length ?? 0;
    if (unsure)
      notes.push(
        `A call of this import got no answer before. ${plural(unsure, "entry of it is", "entries of it are")} in Babia, so the import does not save them again. An undo leaves them, because a parent can have logged them.`,
      );
    if (plan.blocked.length) notes.push(BLOCKED);
    return {
      json: {
        ok: options.dryRun,
        ...(options.dryRun ? { dryRun: true } : { confirmationRequired: true }),
        command,
        plan: head,
        warnings: notes,
        confirm,
        message:
          "Nothing was saved. Show the parent the plan. To save it, run the command in `confirm`.",
      },
      text: [
        `Nothing was saved. This would import ${APPS[app]}'s ${records.nameInExport ? `"${records.nameInExport}"` : "export"} into ${baby.name}'s log:`,
        ...planText(described, options.dropRepeats),
        ...notes.map((each) => `Note: ${each}`),
        "",
        `To save it, run:\n  ${confirm}`,
      ].join("\n"),
      exitCode: options.dryRun ? EXIT.ok : EXIT.confirm,
    };
  }

  if (plan.blocked.length)
    throw new CliError(EXIT.refused, "in_progress", `Nothing new was saved. ${BLOCKED}`, FREE, {
      blocked: described.blocked,
    });
  const create = plan.actions.flatMap(({ action, item }) => (action === "create" ? [item] : []));
  // What no record was taken for yet, to look at again for a displaced one.
  const free = new Map(existing.map((entry) => [entry.id, entry]));
  for (const each of plan.actions) if (each.action !== "create") free.delete(each.existingId);
  // The records that were taken for each entry of Babia.
  const skipped = new Map<string, Skip[]>();
  const skip = (each: Skip) =>
    skipped.set(each.existingId, [...(skipped.get(each.existingId) ?? []), each]);
  for (const each of plan.actions) if (each.action === "skip") skip(each);
  const had = {
    now: new Set(existing.map(({ id }) => id)),
    earlier: new Set(content.there),
  };
  let saved = 0;
  let before = 0;
  let answered = 0;
  let total = create.length;
  for (let next = create; next.length;) {
    content.there = [...new Set([...(content.there ?? []), ...idsBeside(next, existing)])];
    const displaced: ImportItem[] = [];
    for (const batch of batches(next)) {
      try {
        const done = await saveBatch(call, undo, batch, had);
        saved += done.saved;
        before += done.others;
        answered += batch.length;
        // Babia knows by its key that an entry is this record. So a record that
        // was taken for it, because it looks the same, is not in Babia yet.
        for (const id of done.before) {
          displaced.push(...(skipped.get(id) ?? []).map(({ item }) => item));
          skipped.delete(id);
          free.delete(id);
        }
      } catch (error) {
        throw stopped(error, { batch, saved, left: total - answered, path });
      }
    }
    const again = planImport(displaced, [...free.values()], new Map(), records.entries[0]!.at);
    next = [];
    for (const each of again.actions)
      if (each.action === "create") next.push(each.item);
      else if (each.action === "skip") {
        free.delete(each.existingId);
        skip(each);
      }
    total += next.length;
  }
  // Without the records that turned out to be new.
  const skips = [...skipped.values()].flat();
  const inBabiaAlready = skips.length;
  const unsure = content.unsure ?? [];
  const has = content.saved.length + unsure.length + (content.unanswered ?? []).length > 0;
  return {
    json: {
      ok: true,
      command,
      data: {
        ...head,
        inBabiaAlready,
        differs: differing(skips),
        onlyInBabia: unmatched(plan.onlyInBabia.filter(({ id }) => free.has(id))),
        undoList: has ? path : null,
        saved,
        savedBefore: before,
        ...(unsure.length ? { unsure } : {}),
      },
      ...(has
        ? {
            undo: importCommand({
              ...UNDO,
              json: options.json,
              tokenFile: options.tokenFile,
              undo: path,
            }),
          }
        : {}),
    },
    text: [
      `Saved ${plural(saved, "entry", "entries")} in ${baby.name}'s log. ${inBabiaAlready + before} were there before.`,
      ...(before
        ? [
            `${plural(before, "entry was", "entries were")} saved by an earlier import with another list. An undo with this list leaves them.`,
          ]
        : []),
      ...unreadText(described.unread),
      ...(unsure.length ? [unsureText(unsure.length, path)] : []),
      ...(has
        ? [
            `${path} has the ids. It is private. Keep it until the parent is happy with the import, because an undo needs it.`,
          ]
        : []),
    ].join("\n"),
    exitCode: EXIT.ok,
  };
}

const unsureText = (count: number, path: string) =>
  `${plural(count, "entry", "entries")} can be this import's or a parent's own, and an undo leaves them. Their ids are in ${path}, under "unsure".`;

const BLOCKED =
  "A nap or a nursing feed is in progress in Babia since a time in the export, so Babia would refuse what comes after it.";
const FREE =
  "Ask the parent to end it or to delete it in the app, and run the same command again. `blocked` has its id and its time.";

const UNDO: ImportOptions = {
  from: undefined,
  files: [],
  baby: undefined,
  tz: undefined,
  formulaLabel: undefined,
  dropRepeats: false,
  undoList: undefined,
  undo: undefined,
  expect: undefined,
  confirm: false,
  dryRun: false,
  json: false,
  tokenFile: undefined,
  help: false,
};

/** Delete every entry of the list, the newest first. Each leaves the list when it is gone. */
async function deleteSaved(
  call: Call,
  undo: UndoList,
): Promise<{ deleted: number; gone: number; unclear: number }> {
  const { content } = undo;
  const done = { deleted: 0, gone: 0, unclear: 0 };
  while (content.saved.length) {
    const ids = [...new Set(content.saved.slice(-MAX_BATCH).map(({ entryId }) => entryId))];
    const { answer, resent } = await repeatedly(async () => {
      const { deleted, alreadyDeleted } = (await call("delete_entries", { entry_ids: ids })) as {
        deleted?: { id?: string }[];
        alreadyDeleted?: string[];
      };
      if (!Array.isArray(deleted) || !Array.isArray(alreadyDeleted)) throw unanswered(noData());
      const done = new Set([...deleted.map((entry) => entry?.id), ...alreadyDeleted]);
      if (!ids.every((id) => done.has(id))) throw unanswered(noData());
      return { alreadyDeleted };
    });
    const gone = answer.alreadyDeleted.length;
    // After a send with no answer, that send or a parent deleted them.
    done[resent ? "unclear" : "gone"] += gone;
    done.deleted += ids.length - gone;
    content.saved = content.saved.filter(({ entryId }) => !ids.includes(entryId));
    undo.save();
  }
  return done;
}

/** What an undo deletes: the list, and the number of its entries. */
const expectOf = ({ id, saved }: UndoList["content"]) => `${id}-${saved.length}`;

export async function undoImport(options: ImportOptions, token: string): Promise<Outcome> {
  const path = options.undo!;
  const write = options.confirm && !options.dryRun;
  const missing = () =>
    usage(`There is no file ${path}.`, "Name the file that the import made (`undoList`).");
  if (!existsSync(path)) throw missing();
  if (write) UndoList.lock(path);
  // Another undo can remove the file until the lock.
  const undo = UndoList.read(path);
  if (!undo) throw missing();
  const { content } = undo;
  const times = [...content.saved, ...(content.unanswered ?? []).map(({ entry }) => entry)]
    .map(({ at }) => at)
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  const unknown = content.unanswered?.length ?? 0;
  // The number can only be smaller: then an undo stopped, and goes on now.
  const [, shown, count] = /^(.+)-(\d+)$/.exec(options.expect ?? expectOf(content)) ?? [];
  if (shown !== content.id || !(content.saved.length <= Number(count)))
    throw usage(
      `Nothing was deleted. ${path} does not list what the preview showed.`,
      "Another import used the file since. Run the undo without --confirm and --expect, and show the parent what it deletes now.",
    );

  if (!write) {
    const confirm = confirmingImport({ ...options, expect: expectOf(content) });
    const what = `Nothing was deleted. The undo deletes ${plural(content.saved.length, "entry", "entries")}${
      unknown
        ? `, and not the ${unknown} that got no answer: it names those that it finds in Babia`
        : ""
    }.`;
    return {
      json: {
        ok: options.dryRun,
        ...(options.dryRun ? { dryRun: true } : { confirmationRequired: true }),
        command,
        undo: {
          entries: content.saved.length,
          unanswered: unknown,
          from: times[0] ?? null,
          to: times.at(-1) ?? null,
          unsure: content.unsure ?? [],
        },
        confirm,
        message: `${what} It also deletes what a parent changed in those entries. A parent can put a deleted entry back in the app, but only one at a time. To delete them, run the command in \`confirm\`.`,
      },
      text: `${what}\nIt also deletes what a parent changed in those entries.\nTo delete them, run:\n  ${confirm}`,
      exitCode: options.dryRun ? EXIT.ok : EXIT.confirm,
    };
  }

  const call = caller(token);
  // For another family, Babia knows none of the ids.
  const { babies } = (await call("list_babies", {})) as Household;
  if (!babies.some(({ id }) => id === content.babyId))
    throw usage(
      "Nothing was deleted. The baby of this list is not in the family of this API key.",
      "Use the key of the parent who asked for the import.",
    );
  let total: Awaited<ReturnType<typeof deleteSaved>>;
  try {
    if (content.unanswered?.length) {
      const ats = content.unanswered.map(({ entry }) => entry.at);
      undo.findUnsure(await readBabia(call, token, content.babyId, ats));
      undo.save();
    }
    total = await deleteSaved(call, undo);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    const left = content.saved.length;
    const wait = error.details.retryAfter
      ? ` Wait ${error.details.retryAfter} seconds before that.`
      : "";
    throw new CliError(
      error.exitCode,
      error.code,
      `${error.message}\nThe undo stopped. ${left} of the entries in ${path} ${left === 1 ? "is" : "are"} left.`,
      error.exitCode === EXIT.auth
        ? error.remediation
        : `Run the same command again. It goes on from here.${wait}`,
      { ...error.details, left, undoList: path },
    );
  }
  const unsure = content.unsure ?? [];
  // Never saved, or changed or deleted by a parent since.
  const notFound = (content.unanswered ?? []).map(({ entry }) => ({
    at: entry.at,
    type: nameOf(entry),
  }));
  if (!unsure.length) undo.remove();
  return {
    json: {
      ok: true,
      command,
      data: {
        deleted: total.deleted,
        deletedBefore: total.gone,
        ...(total.unclear ? { deletedByUndoOrBefore: total.unclear } : {}),
        ...(notFound.length ? { notFound } : {}),
        ...(unsure.length ? { unsure, undoList: path } : {}),
      },
    },
    text: [
      `Deleted ${plural(total.deleted, "entry", "entries")}. ${total.gone} were deleted before.${
        total.unclear
          ? ` ${total.unclear} more are gone. A call got no answer, so this undo or a parent deleted them.`
          : ""
      }`,
      ...(notFound.length
        ? [
            `${plural(notFound.length, "entry", "entries")} got no answer when they were sent, and are not in Babia as they were sent. The first is a ${notFound[0]!.type} of ${notFound[0]!.at}.`,
          ]
        : []),
      ...(unsure.length
        ? [unsureText(unsure.length, path)]
        : [`${path} is gone, because nothing is left to undo.`]),
    ].join("\n"),
    exitCode: EXIT.ok,
  };
}
