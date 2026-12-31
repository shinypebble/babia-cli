import pkg from "../package.json";
import { type Command, COMMANDS, type Flag, flagsOf, GLOBAL_FLAGS, takes } from "./commands.ts";
import { IMPORT_FLAGS } from "./import/flags.ts";
import { WITH_BUN } from "./run.ts";

const EXAMPLES: Record<string, string[]> = {
  "nursing log": [
    "babia nursing log --left-minutes 10 --right-minutes 5 --confirm",
    'babia nursing log --baby Ada --last-side left --at 2026-01-05T15:00:00-06:00 --text "she was sleepy" --confirm',
  ],
  "bottle log": ["babia bottle log --amount 3.5 --unit oz --minutes-ago 20 --confirm"],
  "diaper log": ["babia diaper log --baby Ada --kind wet --confirm"],
  "food log": [`babia food log --input '{"foods":[{"name":"avocado"}]}' --confirm`],
  "baby add": [`babia baby add --input '{"babies":[{"name":"Ada"}]}' --confirm`],
  "entry import": [
    "babia entry import --stdin --confirm < report.jsonl",
    `printf '%s\\n' '{"type":"diaper","kind":"wet","minutes_ago":30}' | babia entry import --stdin --confirm`,
    "babia entry import --from nara --baby Ada export.csv",
    "babia entry import --from babytime --tz Asia/Seoul --baby Ada activity_Ada_202609.zip --confirm",
    "babia entry import --undo babia-import-nara-1a2b3c4d-5e6f7a8b.json --confirm",
  ],
  "entry list": [
    "babia entry list --hours 24",
    "babia entry list --type nursing",
    "babia entry list --start 2026-01-01 --all > entries.json",
  ],
  "entry edit": ["babia entry edit --entry-id <id> --left-minutes 12 --confirm"],
  "entry delete": ["babia entry delete --entry-id <id> --confirm"],
  "entry delete-many": [
    `babia entry delete-many --input '{"entry_ids":["<id>","<id>"]}' --confirm`,
  ],
};

export const EXTRA_COMMANDS = {
  "auth login": "Save an API key from stdin in the system's keychain (Bun only).",
  "auth status": "Say where the key comes from, and ask Babia if it works.",
  "auth logout": "Remove the key from the keychain.",
  schema: "Print every command, or the JSON Schema of one: babia schema nursing log.",
  agent: "Print the guide for AI agents.",
};
export type ExtraCommand = keyof typeof EXTRA_COMMANDS;

const JSON_FLAG = `  --json  ${GLOBAL_FLAGS.json.help}`;

/** What `--help` says after the summary of each setup command. */
const EXTRA_HELP: Record<ExtraCommand, string> = {
  "auth login": `Usage: pbpaste | ${WITH_BUN} auth login

It reads the key from stdin, and from no other place. Never put the key in the
command itself, because other programs and the shell's history can show it. It
does not ask Babia if the key works: run \`babia auth status\` after it. Node
cannot use the keychain, so set BABIA_TOKEN there, or use --token-file.

It prints {"ok": true, "saved": true}, and never the key.

Flags:
${JSON_FLAG}`,
  "auth status": `Usage: babia auth status [--token-file <path>]

It takes the key from BABIA_TOKEN, then --token-file, then the keychain, and
makes one call to Babia. That call counts toward the limits of the key.

It prints {"ok": true, "source": "BABIA_TOKEN"}, and never the key. It exits with
3 if there is no key or Babia refuses it.

Flags:
  --token-file <string>  ${GLOBAL_FLAGS["token-file"].help}
${JSON_FLAG}`,
  "auth logout": `Usage: ${WITH_BUN} auth logout

It does not revoke the key. The parent does that at
https://babia.app/settings#api-keys. It changes nothing in BABIA_TOKEN or in a
file.

It prints {"ok": true, "removed": true}, or false if there was no key.

Flags:
${JSON_FLAG}`,
  schema: `Usage: babia schema
       babia schema <command>

With no command, it lists every command with its tool and says if it changes the
log. With one, it prints the JSON Schema of its input. The answer is always JSON.
It needs no key and calls nothing.`,
  agent: `Usage: babia agent

The guide is Markdown: how to run the CLI, where the key goes, how to log, what
the limits are, and what each error means. It needs no key and calls nothing.`,
};

export function extraHelp(name: ExtraCommand): string {
  return `babia ${name}\n\n${EXTRA_COMMANDS[name]}\n\n${EXTRA_HELP[name]}`;
}

function rows(pairs: [string, string][]): string {
  const width = Math.max(...pairs.map(([left]) => left.length));
  return pairs.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`).join("\n");
}

const EXITS = `Exit codes:
  0  success
  1  an unexpected fault in the CLI, or Bun or npm could not start it
  2  wrong command, flag, or input: nothing was sent
  3  no API key, or Babia refused it
  4  a write without --confirm: nothing was sent
  5  Babia refused the change: that call saved nothing
  6  too many calls with this key
  7  no answer from Babia: a write may have been saved`;

export function mainHelp(): string {
  const commands = Object.entries(COMMANDS).map(([name, { summary }]): [string, string] => [
    name,
    summary,
  ]);
  return `babia ${pkg.version}: the command line for Babia, the shared baby log.

Usage: babia <command> [flags]
       babia <command> --help
       babia --version

Commands:
${rows(commands)}

Setup and docs:
${rows(Object.entries(EXTRA_COMMANDS))}

The API key comes from BABIA_TOKEN, then --token-file, then the keychain.
A write needs --confirm. Without it, the CLI prints the change and exits with 4.

${EXITS}`;
}

function flagRow({ field, flag, kind, required, schema }: Flag): [string, string] {
  // A field that can be null keeps its choices, and at times its help, inside `anyOf`.
  const parts = [schema, ...(schema.anyOf ?? [])];
  const choices = parts.flatMap((part) => part.enum ?? []);
  const values = choices.length > 0 ? `One of: ${choices.join(", ")}.` : "";
  const help = parts.find((part) => part.description)?.description ?? "";
  const name = kind === null ? `(--input only) ${field}` : `--${flag}`;
  const type = kind === null || kind === "boolean" ? "" : ` <${kind}>`;
  const words = [required ? "Required." : "", help, values].filter((part) => part !== "");
  return [`${name}${type}`, words.join(" ")];
}

export function commandHelp(command: Command): string {
  const { name, tool } = command;
  const flags = flagsOf(tool).map(flagRow);
  const globals = Object.entries(GLOBAL_FLAGS)
    .filter(([flag]) => takes(command, flag))
    .map(([flag, { help, type }]): [string, string] => [
      `--${flag}${type === "string" ? " <string>" : ""}`,
      help,
    ]);
  const examples = EXAMPLES[name] ?? [];
  const files = Object.entries(IMPORT_FLAGS).map(([flag, { help, type }]): [string, string] => [
    `--${flag}${type === "string" ? " <string>" : ""}`,
    help,
  ]);
  return [
    `babia ${name}${tool.readOnly ? "" : " (a write: it needs --confirm)"}`,
    tool.description,
    ...(flags.length ? [`Input:\n${rows(flags)}`] : []),
    `Other flags:\n${rows(globals)}`,
    ...(name === "entry import"
      ? [
          `From the export of another app, with the files after the flags:\n${rows(files)}\n\nWith no --confirm, it reads the files and Babia, prints the plan, and saves\nnothing. Of the other flags, it takes --confirm, --dry-run, --json, and\n--token-file.`,
        ]
      : []),
    ...(examples.length ? [`Examples:\n${examples.map((each) => `  ${each}`).join("\n")}`] : []),
  ].join("\n\n");
}
