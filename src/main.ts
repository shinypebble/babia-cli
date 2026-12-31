#!/usr/bin/env node
import guide from "../SKILL.md" with { type: "text" };
import pkg from "../package.json";
import { confirming, type Globals, pinTimes, readCommand, readFlags, waited } from "./args.ts";
import { findToken, forgetToken, saveToken } from "./auth.ts";
import { callTool, type ToolAnswer, useProxy } from "./client.ts";
import { type Command, COMMANDS, findCommand, takes } from "./commands.ts";
import { CliError, EXIT, usage, reasons } from "./errors.ts";
import { commandHelp, EXTRA_COMMANDS, type ExtraCommand, extraHelp, mainHelp } from "./help.ts";
import { problems } from "./validate.ts";

const BATCH = 20;
/** One wait for the minute limit is a minute. A day's quota is not waited for. */
const LONGEST_WAIT_SECONDS = 120;
const WAITS = 3;

/** JSON for a program, text for a person at a terminal. */
let asJson = !process.stdout.isTTY;

function print(json: unknown, text: string): void {
  process.stdout.write(`${hideKeys(asJson ? JSON.stringify(json, null, 2) : text)}\n`);
}

/**
 * A Babia key is `babia_` and 64 letters. 32 letters in a row or more are a
 * key, whole or cut. Fewer are not: nobody can use so short a piece, and an
 * idempotency_key can start the same way.
 */
const KEYS = /babia_[A-Za-z]{32,}/g;

/** No message may show a key, also not one that was typed in the wrong place. */
function hideKeys(text: string): string {
  return text.replace(KEYS, "[API key]");
}

/** A key in an entry would be shown to both parents, and in the preview. */
function refuseKeys(input: unknown): void {
  if (JSON.stringify(input).search(KEYS) !== -1)
    throw usage(
      "Nothing was sent, because there is an API key on the command line or in the input.",
      "Take the key out. The CLI reads it from BABIA_TOKEN, or from the file that --token-file names.",
    );
}

function noDryRun(globals: Globals): void {
  if (globals.dryRun)
    throw usage("--dry-run is only for a command that saves something.", "Leave it out.");
}

async function readStdin(hint: string): Promise<string> {
  if (process.stdin.isTTY) throw usage("There is nothing on stdin.", hint);
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString("utf8");
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readInput(value: string): Promise<Record<string, unknown>> {
  const text = value === "-" ? await readStdin("Pipe a JSON object to --input -.") : value;
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw usage("--input is not valid JSON.", 'Send one object, for example {"baby":"Ada"}.');
  }
  if (!isObject(input))
    throw usage("--input is not a JSON object.", 'Send one object, for example {"baby":"Ada"}.');
  return input;
}

interface Line {
  line: number;
  entry: Record<string, unknown>;
}

/** The single log tool for a type of entry, where its required fields have the same names. */
const SINGLE: Record<string, string> = {
  bottle: "bottle log",
  diaper: "diaper log",
  meds: "meds log",
};

/**
 * The fields that this type of entry needs. The schema of `log_entries` does
 * not say, and a refusal in a later batch would leave half an import. This
 * reads only what the tool list says. Babia's other rules stay in Babia, and
 * its refusal names the lines that are saved.
 */
function missing(entry: unknown): string[] {
  if (!isObject(entry) || !Object.hasOwn(SINGLE, String(entry.type))) return [];
  const needed = findCommand(SINGLE[String(entry.type)]!)?.tool.inputSchema.required ?? [];
  return needed
    .filter((field) => entry[field] === undefined)
    .map((field) => `Needs "${field}" for ${entry.type}.`);
}

/** The entries of `entry import --stdin`. One wrong line refuses them all. */
async function readLines(command: Command): Promise<Line[]> {
  const text = await readStdin("Pipe JSONL to entry import --stdin, one entry on each line.");
  const schema = command.tool.inputSchema.properties?.entries?.items;
  if (!schema) throw new Error("the tool list has no schema for an entry");
  const lines: Line[] = [];
  const wrong: { line: number; problems: string[] }[] = [];
  for (const [index, raw] of text.split("\n").entries()) {
    if (!raw.trim()) continue;
    const line = index + 1;
    let entry: unknown;
    try {
      entry = JSON.parse(raw);
    } catch {
      wrong.push({ line, problems: ["This line is not valid JSON."] });
      continue;
    }
    const found = [...problems(schema, entry), ...missing(entry)];
    if (found.length) wrong.push({ line, problems: found });
    else lines.push({ line, entry: entry as Record<string, unknown> });
  }
  if (wrong.length)
    throw usage(
      `Nothing was sent. Wrong lines: ${wrong.map(({ line }) => line).join(", ")}.`,
      "Correct those lines and send them all again. `babia schema entry import` has the fields.",
      { lines: wrong },
    );
  if (!lines.length) throw usage("There are no entries on stdin.", "Send one entry on each line.");
  return lines;
}

interface Change {
  input: Record<string, unknown>;
  destructive: boolean;
}

/** True if Babia gives this entry the time at which it arrives. */
function untimed(entry: Record<string, unknown>): boolean {
  return entry.at === undefined && entry.minutes_ago === undefined;
}

/** A yes that comes later moves an entry with no time, so the preview says so. */
function timeNote(command: Command, changes: Change[]): string {
  const { properties = {} } = command.tool.inputSchema;
  const entries = properties.entries
    ? changes.flatMap(({ input }) => input.entries as Record<string, unknown>[])
    : "minutes_ago" in properties && !("entry_id" in properties)
      ? changes.map(({ input }) => input)
      : [];
  const nursing = (entry: Record<string, unknown>) =>
    command.tool.name === "log_nursing" || entry.type === "nursing";
  const open = entries.filter(untimed);
  return [
    open.some((entry) => !nursing(entry))
      ? " With no time, an entry gets the moment you send it. If the parent answers later, add the time."
      : "",
    // Its time fields say when the feed started, so "add the time" would move it.
    open.some(nursing)
      ? " With no time, a nursing feed ends at the moment you send it. If the parent answers later, add the time when the feed started."
      : "",
  ].join("");
}

function preview(command: Command, changes: Change[], globals: Globals): void {
  const confirm = confirming(command, changes[0]?.input ?? {}, globals);
  const relative = JSON.stringify(changes).includes('minutes_ago"');
  const again = `${globals.stdin ? " Send the same lines on stdin again." : ""}${
    relative ? " Some entries have minutes_ago, which counts from the moment you send them." : ""
  }${timeNote(command, changes)}`;
  print(
    {
      ok: globals.dryRun,
      ...(globals.dryRun ? { dryRun: true } : { confirmationRequired: true }),
      command: command.name,
      changes,
      confirm,
      message: `Nothing was sent. To save the change, run the command in \`confirm\`.${again}`,
    },
    `Nothing was sent. This would be saved with ${command.name}:\n${changes
      .map(({ input }) => JSON.stringify(input, null, 2))
      .join("\n")}\n\nTo save it, run:\n  ${confirm}${again && `\n${again.trim()}`}`,
  );
  if (!globals.dryRun) process.exitCode = EXIT.confirm;
}

/** "Lines 1 to 20": the blank lines between two numbers do not matter. */
function range(numbers: number[]): string {
  const [first] = numbers;
  const last = numbers.at(-1);
  return first === last ? `Line ${first}` : `Lines ${first} to ${last}`;
}

/**
 * Make a call, and wait if the minute limit refuses it. The limit refuses a
 * call before Babia reads it, so it is safe to send again.
 */
async function patiently(call: () => Promise<ToolAnswer>): Promise<ToolAnswer> {
  for (let waits = 0; ; waits++) {
    try {
      return await call();
    } catch (error) {
      if (!(error instanceof CliError) || error.code !== "rate_limited" || waits >= WAITS)
        throw error;
      const seconds = Number(error.details.retryAfter);
      if (!(seconds <= LONGEST_WAIT_SECONDS)) throw error;
      await new Promise((done) => setTimeout(done, seconds * 1000));
    }
  }
}

/** The parts of an entry list that `--all` reads. */
interface Page {
  now?: string;
  since: string;
  until?: string | null;
  entries: {
    id: string;
    type: string;
    at: string;
    endedAt: string | null;
    nursing?: { running: boolean };
  }[];
  more: boolean;
}

/** The page, or an error if a part is missing: a wrong page must not end the list early. */
function readPage(data: unknown): Page {
  const timed = (value: unknown) => typeof value === "string" && !Number.isNaN(Date.parse(value));
  if (
    !isObject(data) ||
    typeof data.more !== "boolean" ||
    !timed(data.since) ||
    !Array.isArray(data.entries) ||
    !data.entries.every(
      (entry) =>
        isObject(entry) &&
        typeof entry.id === "string" &&
        typeof entry.type === "string" &&
        timed(entry.at) &&
        (entry.endedAt === null || timed(entry.endedAt)) &&
        (entry.type !== "nursing" ||
          (isObject(entry.nursing) && typeof entry.nursing.running === "boolean")),
    )
  )
    throw noData();
  return data as unknown as Page;
}

/** A nap or a nursing feed that is still in progress. */
function running({ type, endedAt, nursing }: Page["entries"][number]): boolean {
  return (type === "sleep" && !endedAt) || nursing?.running === true;
}

/** Babia's answer has no data that a program can read, or not all of it. */
function noData(): CliError {
  return new CliError(
    EXIT.unavailable,
    "no_data",
    "The answer from Babia does not have the data that this version of the CLI reads.",
    "Run the command without --all and --data-only, or update the CLI.",
    { outcomeUnknown: false },
  );
}

/**
 * Every entry of a range, newest first. Babia lists 200 in one call, before
 * `end`, and two entries can have the same time. So each page starts one
 * millisecond after the last entry of the page before it, and what comes twice
 * is dropped. A page that reaches now also has the naps and feeds in progress,
 * however old, so there they do not say how far the page went.
 */
async function listAll(
  command: Command,
  input: Record<string, unknown>,
  token: string,
): Promise<unknown> {
  const found = new Map<string, Page["entries"][number]>();
  const { hours: _, ...rest } = input;
  let first: Page | undefined;
  let end = Infinity;
  for (let next = input; ;) {
    const { data } = await patiently(() =>
      callTool(command.tool.name, next, { token, readOnly: true }),
    );
    const page = readPage(data);
    first ??= page;
    for (const entry of page.entries) if (!found.has(entry.id)) found.set(entry.id, entry);
    if (!page.more) break;
    const past = page.until && page.now && Date.parse(page.until) < Date.parse(page.now);
    const reached = page.entries
      .filter((entry) => past || !running(entry))
      .map(({ at }) => Date.parse(at));
    const before = end;
    end = Math.min(...reached) + 1;
    if (!(end < before))
      throw new Error(
        "A whole page of entries has the same time, so the CLI cannot read the entries before it.",
      );
    next = { ...rest, start: first.since, end: new Date(end).toISOString() };
  }
  const entries = [...found.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return { ...first, entries, more: false };
}

/** Save the entries in batches of 20. Each batch is all or nothing, but the whole import is not. */
async function saveLines(command: Command, lines: Line[], token: string): Promise<void> {
  const saved: unknown[] = [];
  const texts: string[] = [];
  const began = performance.now();
  for (let start = 0; start < lines.length; start += BATCH) {
    const batch = lines.slice(start, start + BATCH);
    let answer: ToolAnswer;
    try {
      answer = await patiently(() => {
        const minutes = Math.round((performance.now() - began) / 60_000);
        const input = { entries: batch.map(({ entry }) => waited(entry, minutes)) };
        return callTool(command.tool.name, input, { token, readOnly: false });
      });
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      const numbers = (some: Line[]) => some.map(({ line }) => line);
      const progress = {
        savedLines: numbers(lines.slice(0, start)),
        failedLines: numbers(batch),
        notSentLines: numbers(lines.slice(start + BATCH)),
      };
      const told = [
        start && `${range(progress.savedLines)}: saved, do not send again.`,
        `${range(progress.failedLines)}: ${error.details.outcomeUnknown ? "maybe saved" : "not saved"}.`,
        // Babia names a wrong entry by its place in the call, not in the file.
        error.exitCode === EXIT.refused &&
          `Babia counts from 1 in each batch: its entry 1 is line ${batch[0]?.line}.`,
        progress.notSentLines.length && `${range(progress.notSentLines)}: not sent.`,
      ].filter(Boolean);
      throw new CliError(
        error.exitCode,
        error.code,
        `${error.message}\n${told.join(" ")}`,
        error.remediation,
        { ...error.details, ...progress, savedEntries: saved },
      );
    }
    const { entries } = (answer.data ?? {}) as { entries?: unknown[] };
    saved.push(...(entries ?? []));
    texts.push(answer.text);
  }
  print(
    { ok: true, command: command.name, data: { entries: saved }, text: texts.join("\n") },
    texts.join("\n"),
  );
}

async function run(command: Command, args: string[]): Promise<void> {
  const { globals, fields } = readCommand(command, args);
  if (globals.json || globals.all || globals.dataOnly) asJson = true;
  if (globals.help) return void process.stdout.write(`${commandHelp(command)}\n`);
  const { tool } = command;
  // --token-file takes a path. A key in its place would be shown by a preview.
  refuseKeys(globals.tokenFile ?? "");
  if (globals.stdin && tool.name !== "log_entries")
    throw usage("Only entry import reads --stdin.", "Use the flags, or --input -.");
  if (globals.input !== undefined && (globals.stdin || Object.keys(fields).length))
    throw usage("--input is the whole input.", "Use --input, --stdin, or the flags, not two.");

  if (globals.stdin) {
    const lines = await readLines(command);
    refuseKeys(lines);
    if (globals.dryRun || !globals.confirm) {
      const changes: Change[] = [];
      for (let start = 0; start < lines.length; start += BATCH)
        changes.push({
          input: { entries: lines.slice(start, start + BATCH).map(({ entry }) => entry) },
          destructive: tool.destructive,
        });
      return preview(command, changes, globals);
    }
    const { token } = await findToken(globals.tokenFile);
    return saveLines(command, lines, token);
  }

  if (tool.readOnly) noDryRun(globals);
  const input = globals.input === undefined ? fields : await readInput(globals.input);
  refuseKeys(input);
  const wrong = problems(tool.inputSchema, input);
  if (wrong.length)
    throw usage(
      `Nothing was sent. ${wrong.join(" ")}`,
      tool.name === "log_entries"
        ? "Send the entries as JSONL with --stdin."
        : `Run \`babia ${command.name} --help\` for its input.`,
      { problems: wrong },
    );
  if (!tool.readOnly && (globals.dryRun || !globals.confirm))
    return preview(command, [{ input: pinTimes(input), destructive: tool.destructive }], globals);
  const { token } = await findToken(globals.tokenFile);
  if (globals.all)
    return print(
      { ok: true, command: command.name, data: await listAll(command, input, token) },
      "",
    );
  const { data, text } = await callTool(tool.name, input, { token, readOnly: tool.readOnly });
  if (globals.dataOnly && data === null) throw noData();
  const more = (data as { more?: unknown } | null)?.more === true && takes(command, "all");
  const hint = "There are older entries. Add --all to get every entry of the range.";
  print(
    {
      ok: true,
      command: command.name,
      data,
      ...(globals.dataOnly ? {} : { text }),
      ...(more ? { hint } : {}),
    },
    more ? `${text}\n${hint}` : text,
  );
}

async function auth(verb: string, args: string[]): Promise<void> {
  const { globals } = readFlags(args, [], `auth ${verb}`);
  if (globals.json) asJson = true;
  if (globals.help)
    return void process.stdout.write(`${extraHelp(`auth ${verb}` as ExtraCommand)}\n`);
  noDryRun(globals);
  refuseKeys(globals.tokenFile ?? "");
  if (verb === "login") {
    const token = (await readStdin("Pipe the key: `pbpaste | babia auth login`.")).trim();
    if (!token) throw usage("There is no key on stdin.", "Pipe the key to `babia auth login`.");
    await saveToken(token);
    print({ ok: true, saved: true }, "The key is in the keychain.");
  } else if (verb === "logout") {
    const removed = await forgetToken();
    print({ ok: true, removed }, removed ? "The key is gone." : "There was no key.");
  } else {
    const { token, source } = await findToken(globals.tokenFile);
    await callTool("list_babies", {}, { token, readOnly: true });
    print({ ok: true, source }, `Babia accepts the key from ${source}.`);
  }
}

function schema(words: string[]): void {
  asJson = true;
  const [flag] = words.filter((word) => word.startsWith("-") && word !== "--json");
  if (flag) throw usage(`schema has no flag ${flag}.`, "Run `babia schema nursing log`.");
  const name = words.filter((word) => word !== "--json").join(" ");
  if (!name) {
    const commands = Object.keys(COMMANDS).map((each) => {
      const { tool } = findCommand(each)!;
      const { readOnly, destructive, description } = tool;
      return { command: each, tool: tool.name, readOnly, destructive, description };
    });
    return print({ version: pkg.version, commands }, "");
  }
  const command = findCommand(name);
  if (!command) throw unknown(name);
  print({ command: name, ...command.tool, name: undefined, tool: command.tool.name }, "");
}

function unknown(name: string): CliError {
  return usage(`There is no command "${name}".`, "Run `babia --help` for the commands.");
}

async function main(argv: string[]): Promise<void> {
  if (argv.includes("--json")) asJson = true;
  const [first = "--help", second = "", ...rest] = argv;
  if (["--help", "-h", "help"].includes(first)) return void process.stdout.write(`${mainHelp()}\n`);
  if (["--version", "-v"].includes(first)) return void process.stdout.write(`${pkg.version}\n`);
  const words = argv.filter((word) => !["--help", "-h", "--json"].includes(word));
  const asked = argv.includes("--help") || argv.includes("-h");
  if (first === "agent" && words.length === 1 && !asked) return void process.stdout.write(guide);
  if (asked && (first === "agent" || first === "schema"))
    return void process.stdout.write(`${extraHelp(first)}\n`);
  const groups = [...Object.keys(COMMANDS), ...Object.keys(EXTRA_COMMANDS)];
  if (asked && words.length === 1 && groups.some((each) => each.split(" ")[0] === first))
    return void process.stdout.write(`${mainHelp()}\n`);
  if (first === "schema") return schema(argv.slice(1));
  useProxy();
  const name = `${first} ${second}`.trim();
  if (first === "auth" && Object.hasOwn(EXTRA_COMMANDS, name)) return auth(second, rest);
  const command = findCommand(name);
  if (!command) throw unknown(name);
  return run(command, rest);
}

/** A reader that stops early, such as `head`, is not a fault. */
process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code !== "EPIPE") throw error;
});

try {
  await main(process.argv.slice(2));
} catch (thrown) {
  const error =
    thrown instanceof CliError
      ? thrown
      : new CliError(
          EXIT.unexpected,
          "unexpected",
          thrown instanceof Error ? thrown.message : String(thrown),
          "This is a fault in the CLI. Report it at https://github.com/shinypebble/babia-cli/issues.",
        );
  const { code, message, remediation, details, exitCode } = error;
  const body = { ok: false, error: { code, message, remediation, exitCode, ...details } };
  process.stderr.write(
    `${hideKeys(asJson ? JSON.stringify(body, null, 2) : `${message}\n${reasons(details)}${remediation}`)}\n`,
  );
  process.exitCode = exitCode;
}
