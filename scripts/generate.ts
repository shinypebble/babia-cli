/**
 * Save the part of Babia's public tool list that the CLI uses. Run it with
 * `bun run generate` when Babia gets a new tool or field, then read the diff.
 */
interface Listed {
  name: string;
  description: string;
  inputSchema: unknown;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean };
}

const source = process.argv[2] ?? "https://babia.app/mcp/tools.json";
const answer = await fetch(source);
if (!answer.ok) throw new Error(`${source} answered ${answer.status}`);
const { tools } = (await answer.json()) as { tools: Listed[] };
const kept = tools.map(({ name, description, inputSchema, annotations }) => ({
  name,
  description,
  readOnly: annotations.readOnlyHint,
  destructive: annotations.destructiveHint,
  inputSchema,
}));
await Bun.write("src/generated/tools.json", `${JSON.stringify(kept, null, 2)}\n`);
console.log(`Saved ${kept.length} tools.`);
