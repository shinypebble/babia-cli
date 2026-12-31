/** One made-up family in a stand-in for Babia: enough to prove an import and its undo. */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BatchEntry } from "../../src/import/map.ts";
import type { BabiaEntry } from "../../src/import/plan.ts";
import { babia, fake, KEY, ok, type Seen } from "../fake.ts";

export const MINA = "0d5c1f6e-0000-4000-8000-000000000001";
export const sample = (name: string) => join(import.meta.dir, "../fixtures", name);

type Stored = BabiaEntry & { key?: string; input?: string };
type Sent = BatchEntry & { baby: string; idempotency_key: string };

export function babiaEntry(
  entry: Partial<BabiaEntry> & Pick<BabiaEntry, "id" | "type" | "at">,
): BabiaEntry {
  return {
    babyId: MINA,
    endedAt: null,
    amount: null,
    amountUnit: null,
    diaperKind: null,
    label: null,
    note: null,
    noteKind: null,
    doseAmount: null,
    doseUnit: null,
    ...entry,
  };
}

/** An entry as Babia keeps it. */
function stored(id: string, e: Sent): Stored {
  const types: Record<string, string> = { bottle: "feed", nap: "sleep", weight: "note" };
  const base = { id, babyId: e.baby, type: types[e.type] ?? e.type, at: e.at };
  const own = { key: e.idempotency_key, input: JSON.stringify(e) };
  const fields = (): Partial<BabiaEntry> => {
    switch (e.type) {
      case "bottle":
        return { amount: e.amount, amountUnit: e.unit, label: e.label };
      case "diaper":
        return { diaperKind: e.kind };
      case "nap":
        return { endedAt: e.ended_at };
      case "meds":
        return { label: e.medicine, doseAmount: e.dose ?? null, doseUnit: e.unit ?? null };
      case "weight":
        return {
          noteKind: "weight",
          weightGrams: Math.round("pounds" in e ? e.pounds * 453.59237 : e.kilograms * 1000),
        };
      case "nursing":
        return {
          note: e.text ?? null,
          nursing: {
            leftMinutes: Math.round(e.left_minutes ?? 0) || null,
            rightMinutes: Math.round(e.right_minutes ?? 0) || null,
            lastSide:
              e.last_side ??
              (e.left_minutes && !e.right_minutes
                ? "left"
                : e.right_minutes && !e.left_minutes
                  ? "right"
                  : null),
            running: false,
          },
        };
      case "note":
        return { note: e.text ?? null, noteKind: e.note_kind };
    }
  };
  return { ...babiaEntry({ ...base, ...fields() }), ...own };
}

export class Household {
  entries: Stored[] = [];
  babies = [{ id: MINA, name: "Mina", aliases: ["Bean"] }];
  preferences = { feedLabel: "Formula", bottleUnit: "ml" };
  /** The next writes that land, and get no answer. */
  silent = 0;
  /** The next writes that get no answer, and do not land. */
  lost = 0;
  /** The next writes that land, and whose answer has only words. */
  mute = 0;
  /** The next saves that land, and whose answer has no ids. */
  vague = 0;
  /** An entry with this text is refused, with its whole call. */
  refuse: string | undefined;
  readonly folder = mkdtempSync(join(tmpdir(), "babia-import-"));
  readonly server = fake((seen) => this.answer(seen));
  private nextId = 1;

  id = () => `0d5c1f6e-0000-4000-9000-${String(this.nextId++).padStart(12, "0")}`;

  add(entry: Partial<BabiaEntry> & Pick<BabiaEntry, "type" | "at">): Stored {
    const full = babiaEntry({ id: this.id(), ...entry });
    this.entries.push(full);
    return full;
  }

  /** The calls of one tool that came in. */
  calls = (name: string) =>
    this.server.seen
      .filter(({ body }) => body.params.name === name)
      .map(({ body }) => body.params.arguments);

  private refused = (text: string) =>
    Response.json({
      jsonrpc: "2.0",
      id: 1,
      result: { content: [{ type: "text", text }], isError: true },
    });

  private answer({ body }: Seen): Response {
    const { name, arguments: input } = body.params;
    if (name === "list_babies")
      return ok("Babies.", { babies: this.babies, preferences: this.preferences });
    if (name === "recent_entries") return this.list(input);
    if (this.lost > 0) {
      this.lost--;
      return new Response("Bad gateway", { status: 502 });
    }
    const done = name === "delete_entries" ? this.remove(input) : this.save(input);
    if (this.silent > 0) {
      this.silent--;
      return new Response("Bad gateway", { status: 502 });
    }
    if (this.vague > 0 && name === "log_entries") {
      this.vague--;
      return ok("Saved.", { entries: (input.entries as unknown[]).map(() => ({})) });
    }
    if (this.mute > 0) {
      this.mute--;
      return ok("Saved.", null);
    }
    return done;
  }

  private list(input: Record<string, unknown>): Response {
    const now = Date.now();
    const running = (e: Stored) => (e.type === "sleep" && !e.endedAt) || e.nursing?.running;
    const end = input.end === undefined ? now : Date.parse(input.end as string);
    const start =
      input.hours === undefined
        ? Date.parse(input.start as string)
        : now - (input.hours as number) * 3_600_000;
    const found = this.entries
      .filter((e) => {
        const at = Date.parse(e.at);
        if (input.baby !== undefined && e.babyId !== input.baby) return false;
        return (at >= start && at < end) || (end >= now && running(e));
      })
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return ok("Entries.", {
      entries: found.slice(0, 200).map(({ key: _k, input: _i, ...entry }) => entry),
      more: found.length > 200,
      since: new Date(start).toISOString(),
      until: new Date(end).toISOString(),
      now: new Date(now).toISOString(),
    });
  }

  private remove({ entry_ids }: Record<string, unknown>): Response {
    const ids = entry_ids as string[];
    if (ids.length > 20) return this.refused("Too many.");
    if (this.vague > 0) {
      this.vague--;
      return ok("Deleted.", {});
    }
    const there = ids.filter((id) => this.entries.some((e) => e.id === id));
    this.entries = this.entries.filter(({ id }) => !ids.includes(id));
    return ok("Deleted.", {
      deleted: there.map((id) => ({ id })),
      alreadyDeleted: ids.filter((id) => !there.includes(id)),
    });
  }

  private save(input: Record<string, unknown>): Response {
    const sent = input.entries as Sent[];
    if (sent.length > 20) return this.refused("Too many.");
    if (this.refuse && sent.some((e) => "text" in e && e.text === this.refuse))
      return this.refused("Nothing was saved. Entry 1 is wrong.");
    const known = sent.map((e) => this.entries.find(({ key }) => key === e.idempotency_key));
    if (known.some((there, i) => there && there.input !== JSON.stringify(sent[i])))
      return this.refused("Nothing was saved. This key is used.");
    const entries = sent.map((e, i) => {
      const entry = known[i] ?? stored(this.id(), e);
      if (!known[i]) this.entries.push(entry);
      const { key: _k, input: _i, ...shown } = entry;
      return { ...shown, alreadySaved: Boolean(known[i]) };
    });
    return ok("Saved.", { entries });
  }

  /** Run `babia entry import` in this family's own folder. */
  async run(runtime: "node" | "bun", ...args: string[]) {
    const env = { BABIA_TOKEN: KEY, BABIA_URL: this.server.url };
    const { out, err, code } = await babia(
      runtime,
      ["entry", "import", ...args],
      env,
      "",
      this.folder,
    );
    const read = (text: string) => (text.trim() ? JSON.parse(text) : undefined);
    return { out: read(out), err: read(err)?.error, code };
  }

  path = (name: string) => join(this.folder, name);
  files = () => readdirSync(this.folder);
  write = (name: string, text: string) => writeFileSync(this.path(name), text);
  readList = (name: string) => JSON.parse(readFileSync(this.path(name), "utf8"));

  stop(): void {
    void this.server.stop();
    rmSync(this.folder, { recursive: true, force: true });
  }
}
