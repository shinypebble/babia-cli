/** `entry import --from` and `entry import --undo`: their flags, and the words that confirm them. */
import { parseArgs, type ParseArgsConfig } from "node:util";
import { program, quote } from "../args.ts";
import { usage } from "../errors.ts";
import type { SourceApp } from "./types.ts";

export const APPS: Record<SourceApp, string> = {
  babytime: "BabyTime",
  nara: "Nara",
  huckleberry: "Huckleberry",
};

/** Only for these two forms of `entry import`. Files come after them, with no flag. */
export const IMPORT_FLAGS = {
  from: {
    type: "string",
    help: "The app that made the export. One of: babytime, nara, huckleberry.",
  },
  baby: {
    type: "string",
    help: "The baby's name or nickname in Babia, or the id. Needed if the family has two or more.",
  },
  tz: {
    type: "string",
    help: "Only babytime and huckleberry, and needed there: the time zone where the parent logged, for example Asia/Seoul.",
  },
  "formula-label": {
    type: "string",
    help: 'The name for formula that has no name in the export. The default is "Formula".',
  },
  "drop-repeats": {
    type: "boolean",
    help: "Keep one of two equal bottles or diapers in the same minute.",
  },
  "undo-list": {
    type: "string",
    help: "The private file for the ids of the saved entries. The default is in this folder.",
  },
  undo: {
    type: "string",
    help: "Delete the entries that this file lists, and no others.",
  },
  expect: {
    type: "string",
    help: "Only with --undo, from its preview: delete nothing if the file lists something else now.",
  },
} as const;

export interface ImportOptions {
  from: SourceApp | undefined;
  files: string[];
  baby: string | undefined;
  tz: string | undefined;
  formulaLabel: string | undefined;
  dropRepeats: boolean;
  undoList: string | undefined;
  undo: string | undefined;
  expect: string | undefined;
  confirm: boolean;
  dryRun: boolean;
  json: boolean;
  tokenFile: string | undefined;
  help: boolean;
}

/** Whether the flags after `entry import` ask for a file of another app, or for an undo. */
export function isFileImport(args: string[]): boolean {
  return args.some((word) => /^--(from|undo)(=|$)/.test(word));
}

const HINT = "Run `babia entry import --help` for its flags.";

export function readImportFlags(args: string[]): ImportOptions {
  const options: ParseArgsConfig["options"] = {
    confirm: { type: "boolean" },
    "dry-run": { type: "boolean" },
    json: { type: "boolean" },
    "token-file": { type: "string" },
    help: { type: "boolean", short: "h" },
  };
  for (const [name, { type }] of Object.entries(IMPORT_FLAGS)) options[name] = { type };
  let values: Record<string, unknown>;
  let files: string[];
  try {
    const parsed = parseArgs({ args, options, strict: true, allowPositionals: true, tokens: true });
    const seen = new Set<string>();
    for (const token of parsed.tokens) {
      if (token.kind !== "option") continue;
      if (seen.has(token.name)) throw new Error(`--${token.name} is there more than once.`);
      seen.add(token.name);
    }
    values = parsed.values;
    files = parsed.positionals;
  } catch (error) {
    throw usage((error as Error).message, HINT);
  }
  const text = (name: string) => values[name] as string | undefined;
  const from = text("from");
  const read: ImportOptions = {
    from: from as SourceApp | undefined,
    files,
    baby: text("baby"),
    tz: text("tz"),
    formulaLabel: text("formula-label"),
    dropRepeats: values["drop-repeats"] === true,
    undoList: text("undo-list"),
    undo: text("undo"),
    expect: text("expect"),
    confirm: values.confirm === true,
    dryRun: values["dry-run"] === true,
    json: values.json === true,
    tokenFile: text("token-file"),
    help: values.help === true,
  };
  if (read.help) return read;
  // An empty shell variable would otherwise count as a flag that is not there.
  for (const [name, value] of Object.entries(values))
    if (value === "") throw usage(`--${name} is empty.`, HINT);
  if (read.undo !== undefined) {
    const others = Object.keys(IMPORT_FLAGS).filter(
      (name) => name !== "undo" && name !== "expect" && values[name] !== undefined,
    );
    if (others.length || files.length)
      throw usage("--undo takes only the file with the list.", HINT);
    return read;
  }
  if (read.expect !== undefined) throw usage("--expect is only for --undo.", HINT);
  if (from === undefined || !Object.hasOwn(APPS, from))
    throw usage(
      `There is no reader for "${from}".`,
      "--from takes babytime, nara, or huckleberry. For any other app, read the export yourself and send its entries with `babia entry import --stdin`.",
    );
  if (!files.length) throw usage("There is no export file.", "Name the file after the flags.");
  if (from !== "nara" && !read.tz)
    throw usage(
      `--tz is missing. A ${APPS[from as SourceApp]} export does not say its time zone.`,
      "Ask the parent where they logged, and add the zone, for example --tz Asia/Seoul.",
    );
  if (from === "nara" && read.tz)
    throw usage("A Nara export names its own time zone.", "Leave out --tz.");
  if (from === "nara" && files.length > 1)
    throw usage(
      "A Nara export is one file.",
      "Take the newest one, which has the whole history. For two babies, run the command one time for each.",
    );
  if (from === "huckleberry" && files.length > 1)
    throw usage(
      "A Huckleberry export is one file for each child, and it does not name the child.",
      "Run the command one time for each file, with the --baby that it belongs to.",
    );
  return read;
}

/** The exact command that does what the preview shows. */
export const confirmingImport = (options: ImportOptions): string =>
  importCommand({ ...options, confirm: true });

/** The command with these options. Without `confirm`, it only shows what it does. */
export function importCommand(options: ImportOptions): string {
  const words = [program(), "entry import"];
  const add = (name: string, value: string | undefined) => {
    if (value === undefined) return;
    words.push(value.startsWith("-") ? quote(`--${name}=${value}`) : `--${name} ${quote(value)}`);
  };
  add("from", options.from);
  add("undo", options.undo);
  add("expect", options.expect);
  add("baby", options.baby);
  add("tz", options.tz);
  add("formula-label", options.formulaLabel);
  if (options.dropRepeats) words.push("--drop-repeats");
  add("undo-list", options.undoList);
  add("token-file", options.tokenFile);
  if (options.json) words.push("--json");
  if (options.confirm) words.push("--confirm");
  // After `--`, a file name that starts with a dash is still a file name.
  if (options.files.some((file) => file.startsWith("-"))) words.push("--");
  return [...words, ...options.files.map(quote)].join(" ");
}
