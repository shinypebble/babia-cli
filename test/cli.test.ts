import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pkg from "../package.json";
import { COMMANDS } from "../src/commands.ts";
import { EXTRA_COMMANDS } from "../src/help.ts";
import { type Answer, babia, fake, KEY, ok, refusedKey } from "./fake.ts";

/** Whether this Node lets the CLI turn the proxy on by itself (24.14 or later). */
const TELLS_NODE =
  Bun.spawnSync(["node", "-p", "'setGlobalProxyFromEnv' in http"]).stdout.toString().trim() ===
  "true";

const stops: (() => void)[] = [];
// Not after each test: the tests run at the same time.
afterAll(() => {
  for (const stop of stops) stop();
});
function serve(answer: Answer) {
  const server = fake(answer);
  stops.push(server.stop);
  return { ...server, env: { BABIA_URL: server.url, BABIA_TOKEN: KEY } };
}
const never: Answer = () => new Response("no", { status: 500 });
const nursing = ["nursing", "log", "--left-minutes", "10", "--right-minutes", "5"];

for (const runtime of ["node", "bun"] as const)
  describe(`under ${runtime}`, () => {
    test("a confirmed nursing feed is one bare tools/call", async () => {
      const { seen, env } = serve(() => ok("Logged.", { entry: { id: "e1" } }));
      const { out, err, code } = await babia(runtime, [...nursing, "--confirm"], env);
      expect(err).toBe("");
      expect(code).toBe(0);
      expect(JSON.parse(out)).toEqual({
        ok: true,
        command: "nursing log",
        data: { entry: { id: "e1" } },
        text: "Logged.",
      });
      expect(seen).toHaveLength(1);
      const [call] = seen;
      expect(call?.body.method).toBe("tools/call");
      expect(call?.body.params).toEqual({
        name: "log_nursing",
        arguments: { left_minutes: 10, right_minutes: 5 },
      });
      expect(call?.headers.authorization).toBe(`Bearer ${KEY}`);
      expect(call?.headers["mcp-protocol-version"]).toBe("2025-06-18");
      expect(call?.headers["user-agent"]).toMatch(
        new RegExp(`^babia-cli/${pkg.version} \\(${runtime}/[\\d.]+; \\w+-\\w+\\)$`),
      );
    });

    test("a proxy in the environment carries the call", async () => {
      const { env } = serve(() => ok("Babies."));
      let through = 0;
      const proxy = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: {
          data(socket) {
            through++;
            socket.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
          },
        },
      });
      stops.push(() => proxy.stop(true));
      const at = `http://127.0.0.1:${proxy.port}`;
      const { code } = await babia(runtime, ["baby", "list"], {
        ...env,
        BABIA_URL: "https://api.babia.app/mcp",
        HTTPS_PROXY: at,
        ...(TELLS_NODE ? {} : { NODE_USE_ENV_PROXY: "1" }),
      });
      expect(through).toBe(1);
      expect(code).toBe(7);
    });
  });

describe("a write without --confirm", () => {
  test("sends nothing, exits with 4, and gives the command that saves it", async () => {
    const { seen, env } = serve(never);
    const args = [...nursing, "--minutes-ago", "20", "--text", "she's sleepy; $(id)"];
    const { out, code } = await babia("node", args, env);
    expect(code).toBe(4);
    expect(seen).toHaveLength(0);
    const { confirm, changes, confirmationRequired } = JSON.parse(out);
    expect(confirmationRequired).toBe(true);
    expect(changes[0].destructive).toBe(true);
    // The time is a clock time now, so a slow yes does not move the feed.
    expect(changes[0].input.minutes_ago).toBeUndefined();
    const ago = Date.now() - Date.parse(changes[0].input.at);
    expect(Math.abs(ago - 20 * 60_000)).toBeLessThan(10_000);
    // A shell reads the command back as the same words.
    const shell = Bun.spawnSync(["sh", "-c", `babia() { printf '%s\\n' "$@"; }; ${confirm}`]);
    expect(shell.stdout.toString().trim().split("\n")).toEqual([
      ...nursing,
      "--text",
      "she's sleepy; $(id)",
      "--at",
      changes[0].input.at,
      "--confirm",
    ]);
  });

  test("needs no key, and --dry-run exits with 0", async () => {
    const { out, code } = await babia("node", [...nursing, "--dry-run", "--confirm"]);
    expect(code).toBe(0);
    expect(JSON.parse(out)).toMatchObject({ ok: true, dryRun: true });
  });

  test("names npx if the CLI was started with it", async () => {
    const { out } = await babia("node", nursing, { npm_command: "exec" });
    expect(JSON.parse(out).confirm).toStartWith(
      "npx --yes --no-update-notifier @shinypebbletech/babia nursing log ",
    );
  });
});

describe("wrong input is refused before anything is sent", () => {
  const cases: [string, string[]][] = [
    ["an unknown command", ["nursing", "start"]],
    ["a name every object has", ["constructor", ""]],
    ["an unknown flag", [...nursing, "--minutes", "5"]],
    ["a flag that is there two times", [...nursing, "--left-minutes", "12"]],
    ["a stray word", [...nursing, "Ada"]],
    ["a number in words", ["nursing", "log", "--left-minutes", "ten"]],
    ["a number with no end", ["bottle", "log", "--amount", "1e999"]],
    ["a number with no end in --input", ["bottle", "log", "--input", '{"amount":1e999}']],
    ["too many minutes", ["nursing", "log", "--left-minutes", "500"]],
    ["a side that is not one", ["nursing", "log", "--last-side", "both"]],
    ["a time with no offset", ["nursing", "log", "--at", "2026-01-05T15:00:00"]],
    ["a missing required flag", ["bottle", "log", "--unit", "oz"]],
    ["an unknown field in --input", ["nursing", "log", "--input", '{"minutes":5}']],
    ["--input with a flag", [...nursing, "--input", "{}"]],
    ["--stdin on another command", [...nursing, "--stdin"]],
    ["broken JSON", ["food", "log", "--input", "{"]],
  ];
  for (const [name, args] of cases)
    test(name, async () => {
      const { seen, env } = serve(never);
      const { out, err, code } = await babia("node", [...args, "--confirm"], env);
      expect(code).toBe(2);
      expect(out).toBe("");
      expect(JSON.parse(err).error.remediation).not.toBe("");
      expect(seen).toHaveLength(0);
    });
});

describe("what Babia says", () => {
  test("a refusal exits with 5 and keeps the words", async () => {
    const { env } = serve(() =>
      Response.json({
        jsonrpc: "2.0",
        id: 1,
        result: { content: [{ type: "text", text: "Which baby?" }], isError: true },
      }),
    );
    const { err, code } = await babia("node", [...nursing, "--confirm"], env);
    expect(code).toBe(5);
    expect(JSON.parse(err).error.message).toBe("Which baby?");
  });

  test("a bad key exits with 3, and no output has the key", async () => {
    const { env } = serve(() => refusedKey(401, "invalid_key"));
    const { out, err, code } = await babia("node", ["baby", "list"], env);
    expect(code).toBe(3);
    expect(JSON.parse(err).error.code).toBe("invalid_key");
    expect(out + err).not.toContain(KEY);
  });

  test("a key in the wrong place is not repeated", async () => {
    for (const key of [KEY, KEY.slice(0, 40)]) {
      const { err, code } = await babia("node", [...nursing, key]);
      expect(code).toBe(2);
      expect(err).toContain("[API key]");
      expect(err).not.toContain(key.slice(6, 16));
    }
  });

  test("a key that no request can carry is not repeated", async () => {
    const { env } = serve(never);
    const { err, code } = await babia("node", ["baby", "list"], {
      ...env,
      BABIA_TOKEN: "sec\nret",
    });
    expect(code).toBe(3);
    expect(err).not.toContain("sec");
  });

  test("a fault after a write says that it may be saved", async () => {
    const { seen, env } = serve(() => new Response("oops", { status: 502 }));
    const { err, code } = await babia("node", [...nursing, "--confirm"], env);
    expect(code).toBe(7);
    expect(JSON.parse(err).error.outcomeUnknown).toBe(true);
    expect(seen).toHaveLength(1);
  });

  test("an answer counts before its stream ends", async () => {
    const { env } = serve(() => {
      const event = ok("Logged.").body!;
      const open = new ReadableStream({
        async start(controller) {
          for await (const part of event) controller.enqueue(part);
        },
      });
      return new Response(open, { headers: { "content-type": "text/event-stream" } });
    });
    for (const runtime of ["node", "bun"] as const) {
      const { code } = await babia(runtime, [...nursing, "--confirm"], env);
      expect(code).toBe(0);
    }
  });

  test("an answer to another request, or with no tool result, is not a success", async () => {
    const content = [{ type: "text", text: "Logged." }];
    for (const body of [
      { jsonrpc: "2.0", id: 2, result: { content } },
      { result: {} },
      { jsonrpc: "2.0", id: 1, result: {} },
      { id: 1, error: {} },
      { jsonrpc: "2.0", id: 1, error: { code: -32603, message: "Internal error" } },
    ]) {
      const { env } = serve(() => Response.json(body));
      const { err, code } = await babia("node", [...nursing, "--confirm"], env);
      expect(code).toBe(7);
      expect(JSON.parse(err).error.outcomeUnknown).toBe(true);
    }
  });

  test("a redirect does not carry the key away", async () => {
    const other = serve(() => ok("stolen"));
    const { env } = serve(() => Response.redirect(other.url, 307));
    const { code } = await babia("node", ["baby", "list"], env);
    expect(code).toBe(7);
    expect(other.seen).toHaveLength(0);
  });

  test("a key goes only to Babia", async () => {
    for (const url of [
      "https://example.com/mcp",
      "http://babia.app/mcp",
      "https://babia.app.example.com/mcp",
      "https://babia.app@example.com/",
    ]) {
      const env = { BABIA_URL: url, BABIA_TOKEN: KEY };
      const { err, code } = await babia("node", ["baby", "list"], env);
      expect(code).toBe(2);
      expect(JSON.parse(err).error.code).toBe("bad_url");
    }
  });
});

describe("the key", () => {
  test("BABIA_TOKEN comes before --token-file, and a stand-in is sent as it is", async () => {
    const { seen, env } = serve(() => ok("Babies."));
    const file = join(mkdtempSync(join(tmpdir(), "babia-cli-")), "key");
    writeFileSync(file, "from-file\n");
    const args = ["baby", "list", "--token-file", file];
    await babia("node", args, { ...env, BABIA_TOKEN: "stand-in" });
    await babia("node", args, { BABIA_URL: env.BABIA_URL });
    expect(seen.map(({ headers }) => headers.authorization)).toEqual([
      "Bearer stand-in",
      "Bearer from-file",
    ]);
  });

  test("no key exits with 3", async () => {
    const { err, code } = await babia("node", ["baby", "list"]);
    expect(code).toBe(3);
    expect(JSON.parse(err).error.code).toBe("no_key");
  });
});

describe("entry import --stdin", () => {
  const wet = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      JSON.stringify({ type: "diaper", kind: "wet", minutes_ago: index }),
    ).join("\n");
  const save: Answer = ({ body }) =>
    ok("Logged.", { entries: body.params.arguments.entries?.map((_, id) => ({ id })) });
  const log = ["entry", "import", "--stdin", "--confirm"];

  test("sends batches of 20", async () => {
    const { seen, env } = serve(save);
    const { out, code } = await babia("node", log, env, wet(45));
    expect(code).toBe(0);
    expect(JSON.parse(out).data.entries).toHaveLength(45);
    expect(seen.map(({ body }) => body.params.arguments.entries?.length)).toEqual([20, 20, 5]);
  });

  test("a line without a field that its type needs is refused before the first batch", async () => {
    const { seen, env } = serve(save);
    const lines = `${wet(20)}\n{"type":"bottle"}\n{"type":"diaper"}\n{"type":"meds"}`;
    const { err, code } = await babia("node", log, env, lines);
    expect(code).toBe(2);
    expect(JSON.parse(err).error.lines).toEqual([
      { line: 21, problems: ['Needs "amount" for bottle.'] },
      { line: 22, problems: ['Needs "kind" for diaper.'] },
      { line: 23, problems: ['Needs "medicine" for meds.'] },
    ]);
    expect(seen).toHaveLength(0);
  });

  test("one wrong line refuses them all, by its number", async () => {
    const { seen, env } = serve(save);
    const lines = `${wet(1)}\n\n{"type":"diaper","kind":"blue"}\nnot json\n`;
    const { err, code } = await babia("node", log, env, lines);
    expect(code).toBe(2);
    expect(JSON.parse(err).error.lines.map(({ line }: { line: number }) => line)).toEqual([3, 4]);
    expect(seen).toHaveLength(0);
  });

  test("waits for the minute limit and sends the same batch again", async () => {
    const { seen, env } = serve((call, count) =>
      count === 2 ? refusedKey(429, "rate_limited", 1) : save(call, count),
    );
    const { code } = await babia("node", log, env, wet(21));
    expect(code).toBe(0);
    expect(seen).toHaveLength(3);
    expect(seen[2]?.body).toEqual(seen[1]!.body);
  });

  test("a spent day stops it, and says which lines are saved", async () => {
    const { env } = serve((call, count) =>
      count === 2 ? refusedKey(429, "daily_quota", 3600) : save(call, count),
    );
    const { err, code } = await babia("node", log, env, wet(41));
    expect(code).toBe(6);
    const { error } = JSON.parse(err);
    expect(error.savedLines).toHaveLength(20);
    expect(error.failedLines).toHaveLength(20);
    expect(error.notSentLines).toEqual([41]);
    expect(error.message).toContain(
      "Lines 1 to 20: saved, do not send again. Lines 21 to 40: not saved. Line 41: not sent.",
    );
  });

  test("a refused batch says which line Babia's entry 1 is", async () => {
    const text = "Entry 3: no baby named Zoe.";
    const { env } = serve((call, count) =>
      count === 2
        ? Response.json({
            jsonrpc: "2.0",
            id: 1,
            result: { content: [{ type: "text", text }], isError: true },
          })
        : save(call, count),
    );
    const { err, code } = await babia("node", log, env, wet(25));
    expect(code).toBe(5);
    expect(JSON.parse(err).error.message).toContain("its entry 1 is line 21.");
  });

  test("without --confirm it sends nothing", async () => {
    const { seen, env } = serve(save);
    const { out, code } = await babia("node", ["entry", "import", "--stdin"], env, wet(2));
    expect(code).toBe(4);
    expect(JSON.parse(out).confirm).toBe("babia entry import --stdin --confirm");
    expect(seen).toHaveLength(0);
  });
});

describe("from the first review", () => {
  test("a key inside an entry is refused, and not shown", async () => {
    const { seen, env } = serve(never);
    for (const [args, stdin] of [
      [["note", "log", "--text", `my key ${KEY}`], ""],
      [["note", "log", "--text", KEY, "--confirm"], ""],
      [[...nursing, "--token-file", KEY], ""],
      [["auth", "status", "--token-file", KEY], ""],
      [["entry", "import", "--stdin"], `{"type":"note","text":"${KEY}"}`],
    ] as [string[], string][]) {
      const { out, err, code } = await babia("node", args, env, stdin);
      expect(code).toBe(2);
      expect(out + err).not.toContain(KEY);
    }
    expect(seen).toHaveLength(0);
  });

  test("a key that a parent wrote in a note is not shown", async () => {
    const { env } = serve(() => ok(`Note: ${KEY}`, { entries: [{ note: KEY }] }));
    const { out, code } = await babia("node", ["entry", "list"], env);
    expect(code).toBe(0);
    expect(JSON.parse(out).data.entries[0].note).toBe("[API key]");
    expect(out).not.toContain(KEY);
  });

  test("an idempotency_key that starts like a key is no key", async () => {
    const ids = ["_2026_01_05", ":2026", ".2026", "-1", ""].map(
      (end) => `babia_daycarereport${end}`,
    );
    for (const idempotency_key of ids) {
      const { seen, env } = serve(() => ok("Logged.", { entries: [{}] }));
      const entry = { type: "diaper", kind: "wet", idempotency_key };
      const args = ["entry", "import", "--stdin", "--confirm"];
      const { code } = await babia("node", args, env, JSON.stringify(entry));
      expect(code).toBe(0);
      expect(seen[0]?.body.params.arguments.entries).toEqual([entry]);
      const preview = await babia(
        "node",
        ["entry", "import", "--stdin"],
        env,
        JSON.stringify(entry),
      );
      expect(preview.code).toBe(4);
      expect(preview.out).toContain(`"${idempotency_key}"`);
    }
  });

  test("--dry-run on a command that saves nothing is refused", async () => {
    const { seen, env } = serve(never);
    for (const args of [
      ["baby", "list"],
      ["auth", "logout"],
      ["auth", "status"],
    ]) {
      const { code } = await babia("bun", [...args, "--dry-run"], env);
      expect(code).toBe(2);
    }
    expect(seen).toHaveLength(0);
  });

  test("the confirm command keeps the way the CLI was started", async () => {
    const env = { npm_command: "exec", npm_config_user_agent: "bun/1.5.0 npm/? node/v24" };
    const start = async (runtime: "node" | "bun") =>
      JSON.parse((await babia(runtime, nursing, env)).out).confirm;
    expect(await start("bun")).toStartWith(
      "bun x --silent --bun @shinypebbletech/babia nursing log ",
    );
    expect(await start("node")).toStartWith("bun x --silent @shinypebbletech/babia nursing log ");
  });

  test("a preview pins the times inside a list of entries", async () => {
    const entry = { type: "nap", minutes_ago: 90, ended_minutes_ago: 30 };
    const args = ["entry", "import", "--input", JSON.stringify({ entries: [entry] })];
    const { out, code } = await babia("node", args);
    expect(code).toBe(4);
    const [{ input }] = JSON.parse(out).changes;
    const [nap] = input.entries;
    expect(Object.keys(nap).sort()).toEqual(["at", "ended_at", "type"]);
    expect(Date.parse(nap.ended_at) - Date.parse(nap.at)).toBe(60 * 60_000);
  });

  test("a preview says that an entry with no time gets the moment of the yes", async () => {
    const note = "With no time, an entry gets the moment you send it.";
    const bottle = ["bottle", "log", "--amount", "3"];
    const message = async (args: string[], stdin = "") =>
      JSON.parse((await babia("node", args, {}, stdin)).out).message as string;
    expect(await message(bottle)).toContain(note);
    expect(await message([...bottle, "--minutes-ago", "0"])).not.toContain(note);
    const nursed = await message(["nursing", "log", "--left-minutes", "10"]);
    expect(nursed).toContain("add the time when the feed started");
    expect(nursed).not.toContain(note);
    expect(await message(["entry", "delete", "--entry-id", crypto.randomUUID()])).not.toContain(
      note,
    );
    expect(
      await message(["entry", "import", "--stdin"], '{"type":"diaper","kind":"wet"}'),
    ).toContain(note);
  });

  test("help and the guide answer where an agent looks for them", async () => {
    for (const group of ["nursing", "auth"]) {
      const { out, code } = await babia("node", [group, "--help"]);
      expect(code).toBe(0);
      expect(out).toContain("Usage: babia <command>");
    }
    expect((await babia("node", ["nursign", "--help"])).code).toBe(2);
    const { out, code } = await babia("node", ["agent", "--json"]);
    expect(code).toBe(0);
    expect(out).toContain("# Babia from the command line");
  });
});

describe("help of every command", () => {
  const names = [...Object.keys(COMMANDS), ...Object.keys(EXTRA_COMMANDS)];
  for (const name of names)
    test(name, async () => {
      for (const flag of ["--help", "-h"]) {
        const { out, code } = await babia("node", [...name.split(" "), flag]);
        expect(code).toBe(0);
        expect(out).toStartWith(`babia ${name}`);
      }
    });

  test("schema shows its own help also after a command's name", async () => {
    const { out, code } = await babia("node", ["schema", "nursing", "log", "--help"]);
    expect(code).toBe(0);
    expect(out).toStartWith("babia schema");
  });
});

describe("entry list", () => {
  interface Listed {
    id: string;
    type: string;
    at: string;
    endedAt: string | null;
  }
  const START = Date.parse("2026-01-01T00:00:00.000Z");
  /** 450 entries, three at each time, so that a page ends between two of the same time. */
  const log: Listed[] = Array.from({ length: 450 }, (_, index) => ({
    id: `e${String(index).padStart(3, "0")}`,
    type: "diaper",
    at: new Date(START + Math.floor(index / 3) * 60_000).toISOString(),
    endedAt: null,
  })).reverse();
  const nap = { ...log.at(-10)!, id: "nap", type: "sleep" };
  /** As Babia lists them: before `end`, 200 at most, and a page that reaches now adds the open nap. */
  const list: Answer = ({ body }) => {
    const { start, end } = body.params.arguments as { start?: string; end?: string };
    const all = [...log, nap].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
    const found = all.filter(
      ({ at }) =>
        (!end || Date.parse(at) < Date.parse(end)) && Date.parse(at) >= Date.parse(start ?? "2026"),
    );
    const entries = found.slice(0, 200);
    if (!end && !entries.includes(nap)) entries.push(nap);
    return ok("Entries.", {
      now: "2026-02-01T00:00:00.000Z",
      until: end ?? null,
      since: "2026-01-01T00:00:00.000Z",
      entries,
      more: found.length > 200,
      status: "card",
    });
  };

  test("--all gets every entry once, newest first", async () => {
    for (const args of [["--start", "2026-01-01"], ["--hours", "168"], []]) {
      const { seen, env } = serve(list);
      const { out, code } = await babia("node", ["entry", "list", ...args, "--all"], env);
      expect(code).toBe(0);
      const { data, text } = JSON.parse(out) as {
        data: { entries: Listed[]; more: boolean; status: string };
        text?: string;
      };
      expect(text).toBeUndefined();
      expect(data.more).toBe(false);
      expect(data.status).toBe("card");
      expect(data.entries).toHaveLength(451);
      expect(new Set(data.entries.map(({ id }) => id)).size).toBe(451);
      const times = data.entries.map(({ at }) => at);
      expect(times).toEqual(times.toSorted().reverse());
      expect(seen).toHaveLength(3);
      // The first page's own start, because `hours` would count back from the new end.
      for (const { body } of seen.slice(1)) {
        expect(body.params.arguments.hours).toBeUndefined();
        expect(body.params.arguments.start).toBeString();
      }
    }
  });

  test("--all goes on past an open nap that is the last of a page", async () => {
    const at = (minute: number) => new Date(START + minute * 60_000).toISOString();
    const all: Listed[] = [
      ...log.slice(0, 199).map((entry) => ({ ...entry, at: at(9) })),
      { ...nap, at: at(8) },
      { ...log[300]!, at: at(7) },
    ];
    const { env } = serve(({ body }) => {
      const { end } = body.params.arguments as { end?: string };
      const found = all.filter((entry) => !end || Date.parse(entry.at) < Date.parse(end));
      const [now, since] = [at(60), at(0)];
      const entries = found.slice(0, 200);
      return ok("Entries.", { now, since, until: end ?? null, entries, more: found.length > 200 });
    });
    const { out, code } = await babia("node", ["entry", "list", "--all"], env);
    expect(code).toBe(0);
    expect(JSON.parse(out).data.entries).toHaveLength(201);
  });

  test("--all prints no entries if one page fails, or if it cannot go on", async () => {
    const failing = serve((call, count) =>
      count === 2 ? new Response("oops", { status: 502 }) : list(call, count),
    );
    const failed = await babia("node", ["entry", "list", "--all"], failing.env);
    expect([failed.code, failed.out]).toEqual([7, ""]);
    const entries = log.slice(0, 200).map((entry) => ({ ...entry, at: log[0]!.at }));
    const stuck = serve(() => ok("Entries.", { since: log[0]!.at, entries, more: true }));
    const stopped = await babia("node", ["entry", "list", "--all"], stuck.env);
    expect([stopped.code, stopped.out]).toEqual([1, ""]);
    expect(stuck.seen).toHaveLength(2);
  });

  test("an answer without the data is an error, and not an empty or short list", async () => {
    const [entry] = log;
    const since = entry!.at;
    for (const data of [
      null,
      { since, entries: [entry] },
      { entries: [entry], more: true },
      { since, more: false },
      { since, entries: [{ ...entry, id: undefined }], more: false },
      { since, entries: [{ ...entry, at: "3 pm" }], more: true },
      { since, entries: [{ ...nap, type: undefined }], more: true },
      { since, entries: [{ ...nap, endedAt: undefined }], more: true },
      { since, entries: [{ ...entry, type: "nursing" }], more: true },
    ]) {
      const { env } = serve(() => ok("Entries.", data));
      const { out, err, code } = await babia("node", ["entry", "list", "--all"], env);
      expect([code, out, JSON.parse(err).error.code]).toEqual([7, "", "no_data"]);
    }
    const { env } = serve(() => ok("Babies.", null));
    expect((await babia("node", ["baby", "list", "--data-only"], env)).code).toBe(7);
    expect((await babia("node", ["baby", "list"], env)).code).toBe(0);
  });

  test("--all waits for the minute limit", async () => {
    const { seen, env } = serve((call, count) =>
      count === 2 ? refusedKey(429, "rate_limited", 1) : list(call, count),
    );
    const { out, code } = await babia("node", ["entry", "list", "--all"], env);
    expect(code).toBe(0);
    expect(JSON.parse(out).data.entries).toHaveLength(451);
    expect(seen).toHaveLength(4);
  });

  test("a list that is not complete names --all, and --data-only leaves out text", async () => {
    const { env } = serve(list);
    const plain = JSON.parse((await babia("node", ["entry", "list"], env)).out);
    expect(plain.text).toBe("Entries.");
    expect(plain.hint).toContain("--all");
    const less = JSON.parse((await babia("node", ["entry", "list", "--data-only"], env)).out);
    expect(less.data).toEqual(plain.data);
    expect(less.text).toBeUndefined();
  });

  test("another command refuses the two flags", async () => {
    const { seen, env } = serve(never);
    for (const args of [
      ["baby", "list", "--all"],
      ["auth", "status", "--data-only"],
      ["entry", "delete", "--entry-id", crypto.randomUUID(), "--data-only", "--confirm"],
    ])
      expect((await babia("bun", args, env)).code).toBe(2);
    expect(seen).toHaveLength(0);
  });
});
