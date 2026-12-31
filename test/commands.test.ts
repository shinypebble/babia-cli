import { expect, test } from "bun:test";
import pkg from "../package.json";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pinTimes, readCommand, waited } from "../src/args.ts";
import { isFileImport, readImportFlags } from "../src/import/flags.ts";
import { COMMANDS, findCommand, flagsOf, GLOBAL_FLAGS, TOOLS } from "../src/commands.ts";
import { knowsProxyVariable } from "../src/client.ts";
import { reasons } from "../src/errors.ts";
import { commandHelp, EXTRA_COMMANDS, mainHelp } from "../src/help.ts";
import { problems } from "../src/validate.ts";

test("every tool has one command", () => {
  expect(
    Object.values(COMMANDS)
      .map(({ tool }) => tool)
      .sort(),
  ).toEqual(TOOLS.map(({ name }) => name).sort());
});

test("no flag of a tool hides a flag of the CLI, or another of its own", () => {
  for (const tool of TOOLS) {
    const flags = flagsOf(tool).map(({ flag }) => flag);
    expect(new Set(flags).size).toBe(flags.length);
    for (const flag of flags) expect(Object.hasOwn(GLOBAL_FLAGS, flag)).toBe(false);
  }
});

test("a number that a confirm command prints can be read back", () => {
  const command = findCommand("bottle log")!;
  for (const amount of [3.5, 1e21, 1e-7])
    expect(readCommand(command, ["--amount", String(amount)]).fields).toEqual({ amount });
});

test("help names a field for --input as JSON does", () => {
  expect(commandHelp(findCommand("household update")!)).toContain("(--input only) ozPresets");
});

test("help lists the choices of a field that can be null", () => {
  expect(commandHelp(findCommand("baby update")!)).toMatch(
    /--sex <string> +One of: female, male\./,
  );
  expect(commandHelp(findCommand("entry edit")!)).toMatch(/--last-side .*One of: left, right\./);
});

test("every command has help", () => {
  for (const name of Object.keys(COMMANDS)) {
    expect(mainHelp()).toContain(name);
    expect(commandHelp(findCommand(name)!)).toContain(findCommand(name)!.tool.description);
  }
});

/** The `babia` commands that a document shows, without their stdin or output file. */
function shown(text: string): string[][] {
  const real = text.replaceAll("<id>", "00000000-0000-4000-8000-000000000000");
  return [...real.matchAll(/^babia (\w+) ([\w-]+)(.*)$/gm)].map(([, noun, verb, rest = ""]) => {
    const command = rest.replace(/\s[<>].*$/, "");
    const words = command.match(/'[^']*'|"[^"]*"|\S+/g) ?? [];
    return [`${noun} ${verb}`, ...words.map((word) => word.replace(/^(['"])(.*)\1$/, "$2"))];
  });
}

test("the commands in the documents are real", () => {
  const texts = ["SKILL.md", "README.md"].map((file) =>
    readFileSync(join(import.meta.dir, "..", file), "utf8"),
  );
  const commands = [
    ...texts.flatMap(shown),
    ...Object.keys(COMMANDS).flatMap((name) =>
      shown(commandHelp(findCommand(name)!).replace(/^ +babia/gm, "babia")).slice(1),
    ),
  ];
  expect(commands.length).toBeGreaterThan(15);
  for (const [name = "", ...args] of commands) {
    if (name === "entry import" && isFileImport(args)) {
      readImportFlags(args);
      continue;
    }
    const command = findCommand(name);
    if (!command) throw new Error(`"${name}" is not a command`);
    const { globals, fields } = readCommand(command, args);
    if (globals.stdin) continue;
    const input = globals.input === undefined ? fields : JSON.parse(globals.input);
    expect([name, problems(command.tool.inputSchema, input)]).toEqual([name, []]);
  }
  const entry = findCommand("entry import")!.tool.inputSchema.properties!.entries!.items!;
  const lines = [...texts, commandHelp(findCommand("entry import")!)].flatMap(
    (text) => text.match(/\{"type":[^\n']*\}/g) ?? [],
  );
  expect(lines.length).toBeGreaterThan(2);
  for (const line of lines) expect([line, problems(entry, JSON.parse(line))]).toEqual([line, []]);
});

test("a wrong field is named in plain words", () => {
  const { inputSchema } = findCommand("food log")!.tool;
  expect(problems(inputSchema, { foods: [{ food: "avocado" }] })).toContain(
    "foods.0.food: This is not a known field.",
  );
  expect(problems(findCommand("nursing log")!.tool.inputSchema, { at: "3 pm" })).toEqual([
    "at: This is not a time with a UTC offset, such as 2026-01-05T15:00:00-06:00.",
  ]);
});

test("a wait moves no entry, and an entry with a key stays as it is", () => {
  expect(waited({ type: "nap", minutes_ago: 90, ended_minutes_ago: 30 }, 2)).toEqual({
    type: "nap",
    minutes_ago: 92,
    ended_minutes_ago: 32,
  });
  expect(waited({ type: "diaper", kind: "wet" }, 2)).toEqual({
    type: "diaper",
    kind: "wet",
    minutes_ago: 2,
  });
  expect(waited({ type: "diaper", minutes_ago: 10_080 }, 2).minutes_ago).toBe(10_080);
  expect(waited({ type: "nap", minutes_ago: 10_079, ended_minutes_ago: 10_000 }, 3)).toEqual({
    type: "nap",
    minutes_ago: 10_080,
    ended_minutes_ago: 10_001,
  });
  const at = { type: "diaper", kind: "wet", at: "2026-01-05T15:00:00-06:00" };
  const keyed = { type: "diaper", kind: "wet", minutes_ago: 5, idempotency_key: "k" };
  for (const same of [at, keyed, { type: "nursing", left_minutes: 5 }])
    expect(waited(same, 2)).toEqual(same);
  expect(pinTimes({ entries: [keyed] })).toEqual({ entries: [keyed] });
});

test("a terminal shows why each line is wrong", () => {
  const lines = [
    { line: 2, problems: ["kind is not right."] },
    { line: 3, problems: ["One.", "Two."] },
  ];
  expect(reasons({ lines })).toBe("Line 2: kind is not right.\nLine 3: One. Two.\n");
  expect(reasons({})).toBe("");
});

test("only a Node that knows the proxy variable is told to set it", () => {
  const known = ["22.4.1", "22.20.0", "22.21.0", "23.11.0", "24.0.0", "26.1.0"];
  expect(known.filter(knowsProxyVariable)).toEqual(["22.21.0", "24.0.0", "26.1.0"]);
});

test("the documents name the package as npm does", async () => {
  for (const file of ["README.md", "SKILL.md"]) {
    const text = await Bun.file(join(import.meta.dir, "..", file)).text();
    const named = [...text.matchAll(/(?:bun x|npx|install -g)(?: --[\w-]+)* (@[\w@/-]+)/g)];
    expect(named.length).toBeGreaterThan(1);
    for (const [, name] of named) expect(name?.replace(/@latest$|@$/, "")).toBe(pkg.name);
    // Without these flags, the lines of Bun and npm break the JSON on stderr.
    for (const [run] of text.matchAll(/(?:bun x|npx) -.*?@shinypebbletech/g))
      expect(run).toMatch(/^(bun x --silent --bun|npx --no-update-notifier --yes) @/);
  }
});

test("the package has no dependencies, and nothing runs when it is installed", () => {
  expect(Object.keys(pkg)).not.toContain("dependencies");
  expect(Object.keys(pkg)).not.toContain("optionalDependencies");
  for (const hook of ["preinstall", "install", "postinstall", "prepare"])
    expect(Object.keys(pkg.scripts)).not.toContain(hook);
});

test("the guide says each limit and flag that an agent plans with", async () => {
  const guide = await Bun.file(join(import.meta.dir, "../SKILL.md")).text();
  for (const words of ["500 calls a day", "60 calls", "--all", "--data-only", "--version"])
    expect(guide).toContain(words);
  for (const name of Object.keys(EXTRA_COMMANDS)) expect(mainHelp()).toContain(name);
  expect(mainHelp()).toContain("babia --version");
});
