/**
 * Save the part of Babia's public tool list that the CLI uses. Run it with
 * `bun run generate` when Babia gets a new tool or field, then read the diff.
 * With `--release <file>`, it also raises the version and writes the text of a
 * pull request to that file.
 */
import { parseArgs } from "node:util";
import type { Tool } from "../src/commands.ts";
import { compare, describe, keep, raise } from "./tools.ts";

const COPY = "src/generated/tools.json";
const { values, positionals } = parseArgs({
  options: { release: { type: "string" } },
  allowPositionals: true,
});
const source = positionals[0] || "https://babia.app/mcp/tools.json";

/** A file as the last commit has it, so that a second run counts from the same version. */
async function committed<T>(path: string): Promise<T> {
  return (await Bun.$`git show HEAD:${path}`.quiet()).json() as T;
}

const answer = await fetch(source, { signal: AbortSignal.timeout(30_000) });
if (!answer.ok) throw new Error(`${source} answered ${answer.status}`);
const current = await committed<Tool[]>(COPY);
const tools = keep(await answer.json(), current);
const changes = compare(current, tools);
await Bun.write(COPY, `${JSON.stringify(tools, null, 2)}\n`);
for (const [kind, names] of Object.entries(changes))
  for (const name of names) console.log(`${kind}: ${name}`);
console.log(`Saved ${tools.length} tools.`);

if (values.release && Object.values(changes).some((names) => names.length)) {
  const { version } = await committed<{ version: string }>("package.json");
  const next = raise(version, changes);
  const pkg = await Bun.file("package.json").text();
  await Bun.write("package.json", pkg.replace(/"version": "[^"]+"/, `"version": "${next}"`));
  await Bun.write(values.release, describe(changes, next));
}
