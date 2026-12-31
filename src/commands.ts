/**
 * Each command is one Babia tool. The flags, their help, and the input checks
 * all come from the tool's own schema, so this table is all that a new tool
 * needs.
 */
import listed from "./generated/tools.json";

export interface Schema {
  type?: string;
  description?: string;
  enum?: unknown[];
  anyOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  [keyword: string]: unknown;
}

export interface Tool {
  name: string;
  description: string;
  readOnly: boolean;
  destructive: boolean;
  inputSchema: Schema;
}

export const TOOLS = listed as unknown as Tool[];

export const COMMANDS: Record<string, { tool: string; summary: string }> = {
  "baby list": {
    tool: "list_babies",
    summary: "List the babies, with their ids, usual amounts, units, and the time zone.",
  },
  "baby add": {
    tool: "add_babies",
    summary: "Add babies to the family's log.",
  },
  "baby update": {
    tool: "update_baby",
    summary: "Change a baby's name, nicknames, dates, or sex.",
  },
  "household update": {
    tool: "update_household",
    summary: "Change the settings that both parents share.",
  },
  "nursing log": {
    tool: "log_nursing",
    summary: "Log a feed at the breast that is over.",
  },
  "bottle log": {
    tool: "log_bottle",
    summary: "Log a bottle of formula or milk.",
  },
  "diaper log": {
    tool: "log_diaper",
    summary: "Log a diaper change.",
  },
  "nap start": {
    tool: "start_nap",
    summary: "Log that a baby fell asleep.",
  },
  "nap end": {
    tool: "end_nap",
    summary: "Log that a baby woke up.",
  },
  "meds log": {
    tool: "log_meds",
    summary: "Log a dose of a medicine or a vitamin.",
  },
  "food log": {
    tool: "log_food",
    summary: "Log the solid foods of one meal.",
  },
  "weight log": {
    tool: "log_weight",
    summary: "Log a weight.",
  },
  "note log": {
    tool: "log_note",
    summary: "Log a note, for example a bath or a temperature.",
  },
  "entry import": {
    tool: "log_entries",
    summary: "Save many entries at once from a file or a report (JSONL on stdin).",
  },
  "entry list": {
    tool: "recent_entries",
    summary: "List entries, newest first.",
  },
  "entry edit": {
    tool: "edit_entry",
    summary: "Correct an entry.",
  },
  "entry delete": {
    tool: "delete_entry",
    summary: "Delete an entry.",
  },
  "entry delete-many": {
    tool: "delete_entries",
    summary: "Delete up to 20 entries in one call. All of them, or none.",
  },
  "feed trends": {
    tool: "feed_trends",
    summary: "Show each baby's bottles, day by day.",
  },
  "alert list": {
    tool: "list_alerts",
    summary: "Show what looks forgotten.",
  },
  "milestone list": {
    tool: "list_milestones",
    summary: "Show each baby's records and firsts.",
  },
  "feedback send": {
    tool: "send_feedback",
    summary: "Send a message to the people who make Babia.",
  },
};

export interface Command {
  name: string;
  tool: Tool;
}

export function findCommand(name: string): Command | undefined {
  // Own keys only: "constructor" is not a command.
  if (!Object.hasOwn(COMMANDS, name)) return undefined;
  const tool = TOOLS.find((each) => each.name === COMMANDS[name]?.tool);
  return tool && { name, tool };
}

export type FlagKind = "string" | "number" | "boolean";

/** The kind of flag a field can be, or null for a list or an object, which needs `--input`. */
export function flagKind(schema: Schema): FlagKind | null {
  const kinds = new Set(
    (schema.anyOf ?? [schema])
      .map((option) => option.type)
      .filter((type) => type !== undefined && type !== "null"),
  );
  if (kinds.size !== 1) return null;
  const [kind] = kinds;
  if (kind === "string" || kind === "boolean") return kind;
  return kind === "number" || kind === "integer" ? "number" : null;
}

/** `left_minutes` and `birthDate` become `left-minutes` and `birth-date`. */
export function flagName(field: string): string {
  return field.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`).replaceAll("_", "-");
}

export interface Flag {
  field: string;
  flag: string;
  /** Null for a field that only `--input` can give. */
  kind: FlagKind | null;
  required: boolean;
  schema: Schema;
}

export function flagsOf(tool: Tool): Flag[] {
  const required = tool.inputSchema.required ?? [];
  return Object.entries(tool.inputSchema.properties ?? {}).map(([field, schema]) => ({
    field,
    flag: flagName(field),
    kind: flagKind(schema),
    required: required.includes(field),
    schema,
  }));
}

/** The flags that are not a tool's own. A test holds that no tool field has one of these names. */
export const GLOBAL_FLAGS = {
  confirm: { type: "boolean", help: "Save the change. A write without it changes nothing." },
  "dry-run": { type: "boolean", help: "Show the change, send nothing, and exit with 0." },
  input: {
    type: "string",
    help: "The whole input as one JSON object, or - to read it from stdin.",
  },
  stdin: {
    type: "boolean",
    help: "Only entry import: read JSONL from stdin, one entry on each line.",
  },
  all: {
    type: "boolean",
    help: "Only entry list: every entry of the range, not only the newest 200, as JSON without `text`.",
  },
  "data-only": {
    type: "boolean",
    help: "JSON without `text`, which says the same in words. Only `text` says who logged an entry.",
  },
  json: {
    type: "boolean",
    help: "JSON answers. This is the default when stdout is not a terminal.",
  },
  "token-file": { type: "string", help: "Read the API key from this file." },
  help: { type: "boolean", help: "Show the help for a command." },
} as const;

/** Whether a flag of the CLI does something for this command. */
export function takes({ name, tool }: Command, flag: string): boolean {
  if (flag === "confirm" || flag === "dry-run") return !tool.readOnly;
  if (flag === "stdin") return name === "entry import";
  if (flag === "all") return name === "entry list";
  return flag !== "data-only" || tool.readOnly;
}
