/** Read Babia's public tool list, and say what changed in it. */
import type { Schema, Tool } from "../src/commands.ts";

interface Listed {
  name: string;
  description: string;
  inputSchema: Schema;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean };
}

/** The live list must keep this part of the tools. A shorter one is a fault, not a release. */
const LEAST = 0.75;

/** The parts of the list that the CLI uses. It throws if the list cannot be right. */
export function keep(answer: unknown, current: Tool[]): Tool[] {
  const tools = (answer as { tools?: Listed[] } | null)?.tools;
  if (!Array.isArray(tools) || tools.length === 0) throw new Error("the list has no tools");
  if (tools.length < current.length * LEAST)
    throw new Error(`the list has only ${tools.length} tools, and the copy has ${current.length}`);
  const kept = tools.map(({ name, description, inputSchema, annotations }) => {
    // The list becomes text for agents and a pull request, so its names have a plain form.
    if (typeof name !== "string" || !/^[a-z][a-z0-9_]*$/.test(name))
      throw new Error("a tool has no valid name");
    if (typeof description !== "string" || !description || inputSchema?.type !== "object")
      throw new Error(`${name} has no description or no input schema`);
    const { readOnlyHint: readOnly, destructiveHint: destructive } = annotations ?? {};
    // Without these, a command that changes the log could run without --confirm.
    if (typeof readOnly !== "boolean" || typeof destructive !== "boolean")
      throw new Error(`${name} does not say if it changes the log`);
    return { name, description, readOnly, destructive, inputSchema };
  });
  if (new Set(kept.map(({ name }) => name)).size !== kept.length)
    throw new Error("two tools have the same name");
  return kept;
}

/**
 * Each field of a schema by its path, without the fields inside it. The choices
 * of an `anyOf` can have fields too, and two of them the same one, so each path
 * has a list.
 */
function fields(schema: Schema, path = "", found = new Map<string, Schema[]>()) {
  const own = ({ properties: _properties, items: _items, ...rest }: Schema): Schema => rest;
  const { anyOf, ...rest } = own(schema);
  const field = anyOf ? { ...rest, anyOf: anyOf.map(own) } : rest;
  found.set(path, [...(found.get(path) ?? []), field]);
  for (const { properties, items } of [schema, ...(anyOf ?? [])]) {
    for (const [name, inner] of Object.entries(properties ?? {}))
      fields(inner, path ? `${path}.${name}` : name, found);
    if (items) fields(items, `${path}[]`, found);
  }
  return found;
}

const same = (a: unknown, b: unknown) => Bun.deepEquals(a, b, true);

/** Keywords that hold data and not a schema, so a "description" in them is no help text. */
const DATA = ["const", "default", "enum", "examples"];

/** A tool or a schema without its help text. A field can have the name of a keyword too. */
function rules(part: unknown): unknown {
  if (Array.isArray(part)) return part.map(rules);
  if (typeof part !== "object" || part === null) return part;
  return Object.fromEntries(
    Object.entries(part)
      .filter(([key, value]) => !(key === "description" && typeof value === "string"))
      .map(([key, value]) => {
        if (key === "properties") {
          const fields = Object.entries(value as object).map(([name, field]) => [
            name,
            rules(field),
          ]);
          return [key, Object.fromEntries(fields)];
        }
        return [key, DATA.includes(key) ? value : rules(value)];
      }),
  );
}
const sameRules = (a: unknown, b: unknown) => same(rules(a), rules(b));

export interface Changes {
  added: string[];
  /** What the CLI takes or refuses, or whether a command needs --confirm, is different. */
  changed: string[];
  removed: string[];
  /** Only the words are different. */
  reworded: string[];
}

/** The tools and fields that differ, such as `log_bottle` or `log_bottle: amount`. */
export function compare(before: Tool[], after: Tool[]): Changes {
  const changes: Changes = { added: [], changed: [], removed: [], reworded: [] };
  const differs = (name: string, a: unknown, b: unknown) => {
    if (!same(a, b)) changes[sameRules(a, b) ? "reworded" : "changed"].push(name);
  };
  for (const { name } of before)
    if (!after.some((tool) => tool.name === name)) changes.removed.push(name);
  for (const tool of after) {
    const old = before.find(({ name }) => name === tool.name);
    if (!old) {
      changes.added.push(tool.name);
      continue;
    }
    const was = fields(old.inputSchema);
    const is = fields(tool.inputSchema);
    const { inputSchema: _was, ...oldRest } = old;
    const { inputSchema: _is, ...rest } = tool;
    differs(tool.name, [oldRest, was.get("")], [rest, is.get("")]);
    for (const [path, field] of is) {
      if (!was.has(path)) changes.added.push(`${tool.name}: ${path}`);
      else if (path) differs(`${tool.name}: ${path}`, was.get(path), field);
    }
    for (const path of was.keys()) if (!is.has(path)) changes.removed.push(`${tool.name}: ${path}`);
    // A field that moved from one choice to another has the same path in both.
    const told = [changes.added, changes.changed, changes.removed].flat();
    if (!sameRules(old, tool) && !told.some((each) => each.split(":")[0] === tool.name))
      changes.changed.push(tool.name);
  }
  return changes;
}

/** New words are a patch. Every other change is a minor version. */
export function raise(version: string, { added, changed, removed }: Changes): string {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
  return added.length || changed.length || removed.length
    ? `${major}.${minor + 1}.0`
    : `${major}.${minor}.${patch + 1}`;
}

/** A name that cannot end its code span or start other Markdown. */
const plain = (name: string) => name.replace(/[^\w.:[\] -]/g, "?");

/** The text of the pull request. */
export function describe(changes: Changes, version: string): string {
  const list = (title: string, names: string[]) =>
    names.length
      ? `**${title}**\n\n${names.map((name) => `- \`${plain(name)}\``).join("\n")}\n\n`
      : "";
  const breaks =
    changes.removed.length || changes.changed.length
      ? "A changed or removed part can break a parent's script. Say so in the release.\n\n"
      : "";
  return `Babia's live tool list is not the same as the copy in this repository. This updates the copy and raises the version to ${version}. The merge sends that version to npm, where an owner approves it.

${list("Added", changes.added)}${list("Changed", changes.changed)}${list("Removed", changes.removed)}${list("New words only", changes.reworded)}${breaks}Before you merge:

- Read the new text. Agents follow it, and they hold a key that can delete a family's log.
- Does \`SKILL.md\` need a new rule?
- Does the copy at https://babia.app/cli.md need the same change?
- A new tool needs a command in \`src/commands.ts\`. The test "every tool has one command" fails until it has one. Push the command to this branch. The workflow then leaves the branch to you.
`;
}
