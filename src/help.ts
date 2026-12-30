import pkg from "../package.json";
import { type Command, COMMANDS, type Flag, flagsOf, GLOBAL_FLAGS } from "./commands.ts";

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
  ],
  "entry list": ["babia entry list --hours 24", "babia entry list --type nursing"],
  "entry edit": ["babia entry edit --entry-id <id> --left-minutes 12 --confirm"],
  "entry delete": ["babia entry delete --entry-id <id> --confirm"],
};

export const EXTRA_COMMANDS = {
  "auth login": "Save an API key from stdin in the system's keychain (Bun only).",
  "auth status": "Say where the key comes from, and ask Babia if it works.",
  "auth logout": "Remove the key from the keychain.",
  schema: "Print every command, or the JSON Schema of one: babia schema nursing log.",
  agent: "Print the guide for AI agents.",
};

function rows(pairs: [string, string][]): string {
  const width = Math.max(...pairs.map(([left]) => left.length));
  return pairs.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`).join("\n");
}

const EXITS = `Exit codes:
  0  success
  1  an unexpected fault in the CLI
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
    .filter(([flag]) => !(tool.readOnly && (flag === "confirm" || flag === "dry-run")))
    .filter(([flag]) => flag !== "stdin" || name === "entry import")
    .map(([flag, { help, type }]): [string, string] => [
      `--${flag}${type === "string" ? " <string>" : ""}`,
      help,
    ]);
  const examples = EXAMPLES[name] ?? [];
  return [
    `babia ${name}${tool.readOnly ? "" : " (a write: it needs --confirm)"}`,
    tool.description,
    ...(flags.length ? [`Input:\n${rows(flags)}`] : []),
    `Flags of every command:\n${rows(globals)}`,
    ...(examples.length ? [`Examples:\n${examples.map((each) => `  ${each}`).join("\n")}`] : []),
  ].join("\n\n");
}
