import { parseArgs, type ParseArgsConfig } from "node:util";
import { type Command, type Flag, flagsOf, GLOBAL_FLAGS, takes } from "./commands.ts";
import { usage } from "./errors.ts";
import { WITH_BUN, WITH_BUN_ON_NODE, WITH_NPX } from "./run.ts";

export interface Globals {
  confirm: boolean;
  dryRun: boolean;
  input: string | undefined;
  stdin: boolean;
  json: boolean;
  all: boolean;
  dataOnly: boolean;
  tokenFile: string | undefined;
  help: boolean;
}

type Options = NonNullable<ParseArgsConfig["options"]>;

/** The flags that are only for some commands that read the log. Another command refuses them. */
const READ_FLAGS = ["all", "data-only"];

/** Read the flags after a command's words. An unknown, doubled, or stray one is refused. */
export function readFlags(args: string[], flags: Flag[], command: string, refused = READ_FLAGS) {
  const options: Options = {};
  for (const [name, { type }] of Object.entries(GLOBAL_FLAGS))
    if (!refused.includes(name)) options[name] = { type };
  options.help = { type: "boolean", short: "h" };
  for (const { flag, kind } of flags)
    if (kind) options[flag] = { type: kind === "boolean" ? "boolean" : "string" };
  let values: Record<string, unknown>;
  try {
    const parsed = parseArgs({ args, options, strict: true, allowNegative: true, tokens: true });
    const seen = new Set<string>();
    for (const token of parsed.tokens) {
      if (token.kind !== "option") continue;
      if (seen.has(token.name)) throw new Error(`--${token.name} is there more than once.`);
      seen.add(token.name);
    }
    values = parsed.values;
  } catch (error) {
    const onlyInput = flags.filter(({ kind }) => !kind).map(({ field }) => field);
    throw usage(
      (error as Error).message,
      `Run \`babia ${command} --help\` for its flags.${
        onlyInput.length ? ` Only --input can give ${onlyInput.join(", ")}.` : ""
      }`,
    );
  }
  const globals: Globals = {
    confirm: values.confirm === true,
    dryRun: values["dry-run"] === true,
    input: values.input as string | undefined,
    stdin: values.stdin === true,
    json: values.json === true,
    all: values.all === true,
    dataOnly: values["data-only"] === true,
    tokenFile: values["token-file"] as string | undefined,
    help: values.help === true,
  };
  const fields: Record<string, unknown> = {};
  for (const { field, flag, kind } of flags) {
    const value = values[flag];
    if (!kind || value === undefined) continue;
    if (kind === "number") {
      if (!/^-?\d+(\.\d+)?(e[+-]?\d+)?$/.test(value as string))
        throw usage(`--${flag} needs a number.`, "Write it in digits, for example 10 or 3.5.");
      fields[field] = Number(value);
    } else fields[field] = value;
  }
  return { globals, fields };
}

export function readCommand(command: Command, args: string[]) {
  const refused = READ_FLAGS.filter((flag) => !takes(command, flag));
  return readFlags(args, flagsOf(command.tool), command.name, refused);
}

/** A word for a POSIX shell. */
export function quote(word: string): string {
  return /^[\w.,:@%+/-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
}

/** How the caller started the CLI, so that a command it is given works the same way. */
export function program(env: NodeJS.ProcessEnv = process.env): string {
  // Bun sets npm_command too, so it comes first. Only --bun can read the keychain.
  // `bun x`, not `bunx`: some machines, such as Muse's, have no `bunx` program.
  if (env.npm_config_user_agent?.startsWith("bun/"))
    return process.versions.bun ? WITH_BUN : WITH_BUN_ON_NODE;
  return env.npm_command === "exec" ? WITH_NPX : "babia";
}

/** The exact command that saves this change. */
export function confirming(command: Command, input: Record<string, unknown>, globals: Globals) {
  const words = [program(), command.name];
  const flag = (name: string, value: string) =>
    value.startsWith("-") ? quote(`--${name}=${value}`) : `--${name} ${quote(value)}`;
  if (globals.stdin) words.push("--stdin");
  else if (globals.input !== undefined) words.push(flag("input", JSON.stringify(input)));
  else
    for (const { field, flag: name } of flagsOf(command.tool)) {
      const value = input[field];
      if (value === undefined) continue;
      if (typeof value === "boolean") words.push(value ? `--${name}` : `--no-${name}`);
      else words.push(flag(name, String(value)));
    }
  if (globals.tokenFile !== undefined) words.push(flag("token-file", globals.tokenFile));
  if (globals.json) words.push("--json");
  words.push("--confirm");
  return words.join(" ");
}

/**
 * The input with "minutes ago" turned into a clock time, so that the change
 * keeps its time however long the parent takes to say yes. An entry with an
 * `idempotency_key` stays as it is: Babia compares it with the saved one, so a
 * new time would refuse the same entry the second time.
 */
export function pinTimes(
  input: Record<string, unknown>,
  now = new Date(),
): Record<string, unknown> {
  if (input.idempotency_key !== undefined) return input;
  const pinned = { ...input };
  if (Array.isArray(pinned.entries))
    pinned.entries = pinned.entries.map((entry) => pinTimes(entry as Record<string, unknown>, now));
  for (const [ago, at] of [
    ["minutes_ago", "at"],
    ["ended_minutes_ago", "ended_at"],
  ] as const) {
    if (typeof pinned[ago] !== "number" || pinned[at] !== undefined) continue;
    pinned[at] = new Date(now.getTime() - (pinned[ago] as number) * 60_000).toISOString();
    delete pinned[ago];
  }
  return pinned;
}

/** The most that Babia takes, a week. A minute less matters little in an entry that old. */
const MOST_MINUTES_AGO = 10_080;

/**
 * An entry of an import that began `minutes` ago, so that a wait for the call
 * limit does not move it. It adds minutes and names no clock time, because this
 * computer's clock can be wrong. A nursing feed with no time ended just now, and
 * no field says that it ended earlier, so it stays as it is.
 */
export function waited(entry: Record<string, unknown>, minutes: number): Record<string, unknown> {
  if (minutes === 0 || entry.idempotency_key !== undefined) return entry;
  const moved = { ...entry };
  const given = ["minutes_ago", "ended_minutes_ago"].filter(
    (ago) => typeof moved[ago] === "number",
  );
  // Both ends of a nap move by the same minutes, so its length stays.
  const oldest = Math.max(0, ...given.map((ago) => moved[ago] as number));
  const by = Math.min(minutes, MOST_MINUTES_AGO - oldest);
  for (const ago of given) moved[ago] = (moved[ago] as number) + by;
  if (moved.at === undefined && moved.minutes_ago === undefined && moved.type !== "nursing")
    moved.minutes_ago = minutes;
  return moved;
}
