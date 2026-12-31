/**
 * The private file with the ids of what an import saved, which is all that an
 * undo deletes. It also holds each call before the call goes out, so that the
 * next run can find what a call with no answer saved.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { CliError, EXIT, usage } from "../errors.ts";
import type { BatchEntry, ImportItem } from "./map.ts";
import { type BabiaEntry, isAsSent } from "./plan.ts";

/** What of an item goes to Babia. */
export type SentItem = Pick<ImportItem, "key" | "entry">;

export interface SavedRecord {
  key: string;
  entryId: string;
  at: string;
  /** What the import sent it as. */
  type: string;
}

interface Content {
  version: 1;
  babyId: string;
  /** Of this list alone, so an undo deletes from the list that its preview showed. */
  id: string;
  /** The export that it is for. An undo deletes all of the list, so it holds one import. */
  export: string;
  saved: SavedRecord[];
  /** Ids that were in Babia, in the same minutes, before the import sent anything. */
  there?: string[];
  /** Entries that were sent, and got no answer. */
  unanswered?: SentItem[];
  /**
   * Entries that a call with no answer can have made, or a parent. An undo
   * leaves them, and names them.
   */
  unsure?: SavedRecord[];
}

const isRecord = (value: unknown): value is SavedRecord => {
  const { key, entryId, at, type } = (value ?? {}) as Partial<SavedRecord>;
  return [key, entryId, at, type].every((each) => typeof each === "string");
};
const isSent = (value: unknown): value is SentItem => {
  const { key, entry } = (value ?? {}) as { key?: unknown; entry?: Partial<BatchEntry> };
  return typeof key === "string" && typeof entry?.type === "string" && typeof entry.at === "string";
};

function isContent(value: unknown): value is Content {
  const {
    version,
    babyId,
    id,
    export: from,
    saved,
    there = [],
    unanswered = [],
    unsure = [],
  } = (value ?? {}) as Partial<Content>;
  return (
    version === 1 &&
    typeof babyId === "string" &&
    typeof id === "string" &&
    typeof from === "string" &&
    Array.isArray(saved) &&
    saved.every(isRecord) &&
    Array.isArray(there) &&
    there.every((id) => typeof id === "string") &&
    Array.isArray(unanswered) &&
    unanswered.every(isSent) &&
    Array.isArray(unsure) &&
    unsure.every(isRecord)
  );
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

export class UndoList {
  private constructor(
    readonly path: string,
    readonly content: Content,
  ) {}

  /** The list in this file, or undefined if there is no such file. */
  static read(path: string): UndoList | undefined {
    if (!existsSync(path)) return undefined;
    let content: unknown;
    try {
      content = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      content = undefined;
    }
    if (!isContent(content))
      throw usage(
        `${path} is not the list of an import.`,
        "Name the file that `babia entry import --from` made.",
      );
    return new UndoList(path, content);
  }

  static empty(path: string, babyId: string, from: string): UndoList {
    return new UndoList(path, {
      version: 1,
      babyId,
      id: randomUUID().slice(0, 8),
      export: from,
      saved: [],
    });
  }

  /**
   * Keep the file for this process until it ends: two that write it would lose
   * each other's ids. Only one process can create the lock file. A process that
   * was killed leaves it behind, and then a person deletes it.
   */
  static lock(path: string): void {
    const lock = `${path}.lock`;
    try {
      writeFileSync(lock, String(process.pid), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST")
        throw usage(
          `The file ${lock} cannot be written (${(error as NodeJS.ErrnoException).code}).`,
          "Name a file in a folder that you can write to, with --undo-list.",
        );
      let pid = 0;
      try {
        // An empty lock can be one that a run is creating right now.
        pid = Number(readFileSync(lock, "utf8"));
      } catch {
        // It is gone again: the other run ended.
      }
      throw new CliError(
        EXIT.usage,
        "locked",
        `Nothing was sent. ${
          pid && !isRunning(pid) ? "A run that was stopped left" : "Another run is using"
        } ${lock}.`,
        "If no other import or undo runs, delete that file and run the command again.",
      );
    }
    process.once("exit", () => rmSync(lock, { force: true }));
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
      process.once(signal, () => process.exit(130));
  }

  /** Only this user can read it, and it is whole or not there: a crash must not lose the ids. */
  save(): void {
    // A new name each time, so no other file is ever written over.
    const next = `${this.path}.${randomUUID()}.new`;
    writeFileSync(next, JSON.stringify(this.content, null, 2), { flag: "wx", mode: 0o600 });
    renameSync(next, this.path);
  }

  /**
   * Find in Babia what the calls with no answer can have saved. Sending them
   * again would tell, but it would also save what never arrived. Babia does not
   * say who made an entry, and a parent can log the same one, so an undo never
   * deletes these. Returns how many it found.
   */
  findUnsure(existing: BabiaEntry[]): number {
    const { content } = this;
    if (!content.unanswered) return 0;
    const known = new Set([
      ...(content.there ?? []),
      ...[...content.saved, ...(content.unsure ?? [])].map(({ entryId }) => entryId),
    ]);
    const found: SavedRecord[] = [];
    const left = content.unanswered.filter(({ key, entry }) => {
      const there = existing.find(
        (e) => !known.has(e.id) && e.babyId === content.babyId && isAsSent(entry, e),
      );
      if (!there) return true;
      known.add(there.id);
      found.push({ key, entryId: there.id, at: entry.at, type: entry.type });
      return false;
    });
    this.settle(left);
    if (found.length) (content.unsure ??= []).push(...found);
    return found.length;
  }

  /** What is still not answered. */
  settle(left: SentItem[]): void {
    if (left.length) this.content.unanswered = left;
    else delete this.content.unanswered;
  }

  /** The file holds nothing more that an undo needs. */
  remove(): void {
    rmSync(this.path, { force: true });
  }
}
