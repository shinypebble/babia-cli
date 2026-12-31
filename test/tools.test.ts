import { expect, test } from "bun:test";
import { type Tool, TOOLS } from "../src/commands.ts";
import { compare, describe as text, keep, raise } from "../scripts/tools.ts";

/** The copy in the form of the live list. */
const live = () => ({
  tools: structuredClone(TOOLS).map(({ readOnly, destructive, ...tool }) => ({
    ...tool,
    annotations: { readOnlyHint: readOnly, destructiveHint: destructive },
  })),
});
const changed = (edit: (tools: Tool[]) => void) => {
  const tools = structuredClone(TOOLS);
  edit(tools);
  return compare(TOOLS, tools);
};
const tool = (tools: Tool[], name: string) => tools.find((each) => each.name === name)!;

test("the same list is no change", () => {
  expect(keep(live(), TOOLS)).toEqual(TOOLS);
  expect(compare(TOOLS, keep(live(), TOOLS))).toEqual({
    added: [],
    changed: [],
    removed: [],
    reworded: [],
  });
});

test("a list that cannot be right stops the job", () => {
  const { tools } = live();
  const [first, ...rest] = tools;
  for (const wrong of [
    null,
    {},
    { tools: [] },
    { tools: tools.slice(0, 5) },
    { tools: [first, ...tools] },
    { tools: [{ ...first, name: "no `name`" }, ...rest] },
    { tools: [{ ...first, description: "" }, ...rest] },
    { tools: [{ ...first, inputSchema: undefined }, ...rest] },
    { tools: [{ ...first, annotations: {} }, ...rest] },
  ])
    expect(() => keep(wrong, TOOLS)).toThrow();
});

test("each change is named by its tool and field", () => {
  expect(changed((tools) => (tool(tools, "log_bottle").description += " New."))).toEqual({
    added: [],
    changed: [],
    removed: [],
    reworded: ["log_bottle"],
  });
  const { added, removed, reworded } = changed((tools) => {
    const { properties } = tool(tools, "log_bottle").inputSchema;
    properties!.warm = { type: "boolean" };
    properties!.amount!.description = "Other words.";
    delete properties!.unit;
    const food = tool(tools, "log_food").inputSchema.properties!.foods!.items!;
    food.properties!.color = { type: "string" };
    tools.push({ ...tool(tools, "log_note"), name: "log_test_only" });
  });
  expect(added.sort()).toEqual(["log_bottle: warm", "log_food: foods[].color", "log_test_only"]);
  expect(reworded).toEqual(["log_bottle: amount"]);
  expect(removed).toEqual(["log_bottle: unit"]);
});

test("a field inside one choice of a field is found too", () => {
  const dose = (tools: Tool[]) =>
    tool(tools, "update_household").inputSchema.properties!.medPresets!.items!.properties!.dose!;
  const part = dose(TOOLS).anyOf!.findIndex(({ properties }) => properties?.amount);
  expect(changed((tools) => delete dose(tools).anyOf![part]!.properties!.amount)).toEqual({
    added: [],
    changed: [],
    removed: ["update_household: medPresets[].dose.amount"],
    reworded: [],
  });
  expect(
    changed((tools) => (dose(tools).anyOf![part]!.properties!.amount!.description = "Other."))
      .reworded,
  ).toEqual(["update_household: medPresets[].dose.amount"]);
});

test("a field that moves to another choice is a change", () => {
  const list = (...choices: Record<string, { type: string }>[]): Tool[] => [
    {
      ...TOOLS[0]!,
      name: "log_it",
      inputSchema: {
        type: "object",
        anyOf: choices.map((properties) => ({ type: "object", properties })),
      },
    },
  ];
  const [a, b] = [{ a: { type: "string" } }, { b: { type: "string" } }];
  const [before, after] = [list({ ...a, ...b }, {}), list(a, b)];
  expect(compare(before, after).changed).toEqual(["log_it"]);
  after[0]!.description += " New.";
  expect(compare(before, after)).toMatchObject({ changed: ["log_it"], reworded: ["log_it"] });
});

test("a description inside a value is not help text", () => {
  const list = (description: string): Tool[] => [
    { ...TOOLS[0]!, name: "log_it", inputSchema: { type: "object", const: { description } } },
  ];
  expect(compare(list("a"), list("b"))).toMatchObject({ changed: ["log_it"], reworded: [] });
});

test("a tool that now changes the log is a change", () => {
  expect(changed((tools) => (tool(tools, "list_babies").readOnly = false)).changed).toEqual([
    "list_babies",
  ]);
});

test("a field that is now required, or takes other values, is more than new words", () => {
  const { changed: rules, reworded } = changed((tools) => {
    const { inputSchema } = tool(tools, "log_bottle");
    inputSchema.required = [...(inputSchema.required ?? []), "unit"];
    inputSchema.properties!.amount!.maximum = 5;
  });
  expect(rules).toEqual(["log_bottle", "log_bottle: amount"]);
  expect(reworded).toEqual([]);
});

test("new words raise the patch, and every other change the minor version", () => {
  const none = { added: [], changed: [], removed: [], reworded: [] };
  expect(raise("0.2.3", { ...none, reworded: ["a"] })).toBe("0.2.4");
  expect(raise("0.2.3", { ...none, changed: ["a"] })).toBe("0.3.0");
  expect(raise("0.2.3", { ...none, added: ["a"], changed: ["b"] })).toBe("0.3.0");
  expect(raise("0.2.3", { ...none, removed: ["a"] })).toBe("0.3.0");
});

test("the pull request warns only about a part that can break a script", () => {
  const none = { added: ["log_test_only"], changed: [], removed: [], reworded: [] };
  expect(text(none, "0.3.0")).toContain("- `log_test_only`");
  expect(text(none, "0.3.0")).not.toContain("break a parent's script");
  expect(text({ ...none, removed: ["log_note"] }, "0.3.0")).toContain("break a parent's script");
});
