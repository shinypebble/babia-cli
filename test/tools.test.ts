import { expect, test } from "bun:test";
import { type Schema, type Tool, TOOLS } from "../src/commands.ts";
import { type Changes, compare, describe as text, keep, raise } from "../scripts/tools.ts";

const word = (description: string): Schema => ({ type: "string", description });
/** A list of its own, so that a change in Babia's real tools breaks no test here. */
const LIST: Tool[] = [
  {
    name: "log_tea",
    description: "Log a tea.",
    readOnly: false,
    destructive: true,
    inputSchema: {
      type: "object",
      properties: {
        amount: { type: "number", description: "How much." },
        unit: word("The unit."),
        default: word("A field with the name of a keyword."),
        cups: {
          type: "array",
          items: {
            type: "object",
            properties: {
              size: {
                anyOf: [{ type: "object", properties: { ml: word("ml") } }, { type: "null" }],
              },
            },
          },
        },
      },
      required: ["amount"],
    },
  },
  {
    name: "list_teas",
    description: "List them.",
    readOnly: true,
    destructive: false,
    inputSchema: { type: "object", properties: {} },
  },
];
const NONE: Changes = { added: [], changed: [], removed: [], reworded: [] };

/** What `compare` says after `edit` changed the tools. */
function after(edit: (tea: Tool, tools: Tool[]) => void): Changes {
  const tools = structuredClone(LIST);
  edit(tools[0]!, tools);
  return compare(LIST, tools);
}
const field = ({ inputSchema }: Tool, name: string) => inputSchema.properties![name]!;

/** Tools in the form of the live list. */
const live = (tools: Tool[]) => ({
  tools: tools.map(({ readOnly, destructive, ...tool }) => ({
    ...tool,
    annotations: { readOnlyHint: readOnly, destructiveHint: destructive },
  })),
});

test("the same list is no change", () => {
  expect(keep(live(TOOLS), TOOLS)).toEqual(TOOLS);
  expect(compare(TOOLS, keep(live(TOOLS), TOOLS))).toEqual(NONE);
});

test("a list that cannot be right stops the job", () => {
  const { tools } = live(LIST);
  const [first, ...rest] = tools;
  for (const wrong of [
    null,
    {},
    { tools: [] },
    { tools: rest },
    { tools: [first, ...tools] },
    { tools: [{ ...first, name: "no `name`" }, ...rest] },
    { tools: [{ ...first, description: "" }, ...rest] },
    { tools: [{ ...first, inputSchema: undefined }, ...rest] },
    { tools: [{ ...first, annotations: {} }, ...rest] },
  ])
    expect(() => keep(wrong, LIST)).toThrow();
  expect(keep({ tools }, LIST)).toEqual(LIST);
});

test("each change is named by its tool and field", () => {
  expect(after((tea) => (tea.description += " New."))).toEqual({ ...NONE, reworded: ["log_tea"] });
  expect(
    after((tea, tools) => {
      tea.inputSchema.properties!.warm = { type: "boolean" };
      field(tea, "cups").items!.properties!.color = word("The color.");
      field(tea, "amount").description = "Other words.";
      delete tea.inputSchema.properties!.unit;
      tools.push({ ...tools[1]!, name: "list_cups" });
    }),
  ).toEqual({
    added: ["log_tea: cups[].color", "log_tea: warm", "list_cups"],
    changed: [],
    removed: ["log_tea: unit"],
    reworded: ["log_tea: amount"],
  });
  // Another order is no change.
  expect(
    after((tea) => {
      const { properties } = tea.inputSchema;
      tea.inputSchema.properties = Object.fromEntries(Object.entries(properties!).reverse());
    }),
  ).toEqual(NONE);
  expect(after((_, tools) => tools.pop())).toEqual({ ...NONE, removed: ["list_teas"] });
});

test("a field inside one choice of a field is found too", () => {
  const choice = (tea: Tool) => field(tea, "cups").items!.properties!.size!.anyOf![0]!.properties!;
  const path = "log_tea: cups[].size.ml";
  expect(after((tea) => delete choice(tea).ml)).toEqual({ ...NONE, removed: [path] });
  expect(after((tea) => (choice(tea).ml!.description = "New."))).toEqual({
    ...NONE,
    reworded: [path],
  });
});

test("a field that moves to another choice is a change", () => {
  const list = (...choices: Record<string, Schema>[]): Tool[] => [
    {
      ...LIST[0]!,
      inputSchema: {
        type: "object",
        anyOf: choices.map((properties) => ({ type: "object", properties })),
      },
    },
  ];
  const [a, b] = [{ a: word("a") }, { b: word("b") }];
  const [before, moved] = [list({ ...a, ...b }, {}), list(a, b)];
  expect(compare(before, moved)).toEqual({ ...NONE, changed: ["log_tea"] });
  moved[0]!.description += " New.";
  expect(compare(before, moved)).toEqual({ ...NONE, changed: ["log_tea"], reworded: ["log_tea"] });
});

test("only help text counts as words", () => {
  // The value of a const is data, and a field can have the name of a keyword.
  const list = (description: string): Tool[] => [
    { ...LIST[0]!, inputSchema: { type: "object", const: { description } } },
  ];
  expect(compare(list("a"), list("b"))).toEqual({ ...NONE, changed: ["log_tea"] });
  expect(after((tea) => (field(tea, "default").description = "New."))).toEqual({
    ...NONE,
    reworded: ["log_tea: default"],
  });
});

test("a new rule, or a tool that now changes the log, is more than words", () => {
  expect(
    after((tea) => {
      tea.inputSchema.required!.push("unit");
      field(tea, "amount").maximum = 5;
    }),
  ).toEqual({ ...NONE, changed: ["log_tea", "log_tea: amount"] });
  expect(after((_, tools) => (tools[1]!.readOnly = false)).changed).toEqual(["list_teas"]);
});

test("new words raise the patch, and every other change the minor version", () => {
  expect(raise("0.2.3", { ...NONE, reworded: ["a"] })).toBe("0.2.4");
  for (const kind of ["added", "changed", "removed"] as const)
    expect(raise("0.2.3", { ...NONE, [kind]: ["a"], reworded: ["b"] })).toBe("0.3.0");
});

test("the pull request warns about a part that can break a script, and shows plain names", () => {
  const added = text({ ...NONE, added: ["log_tea: cups[].size"] }, "0.3.0");
  expect(added).toContain("- `log_tea: cups[].size`");
  expect(added).not.toContain("break a parent's script");
  for (const kind of ["changed", "removed"] as const)
    expect(text({ ...NONE, [kind]: ["log_tea"] }, "0.3.0")).toContain("break a parent's script");
  expect(text({ ...NONE, added: ["log_tea: x`\n\n# <b>"] }, "0.3.0")).toContain(
    "`log_tea: x???? ?b?`",
  );
});
