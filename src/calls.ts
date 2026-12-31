/** Calls that wait for the minute limit, and the list that takes more than one call. */
import { callTool, type ToolAnswer } from "./client.ts";
import { CliError, EXIT } from "./errors.ts";

/** One wait for the minute limit is a minute. A day's quota is not waited for. */
const LONGEST_WAIT_SECONDS = 120;
const WAITS = 3;

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Make a call, and wait if the minute limit refuses it. The limit refuses a
 * call before Babia reads it, so it is safe to send again.
 */
export async function patiently(call: () => Promise<ToolAnswer>): Promise<ToolAnswer> {
  for (let waits = 0; ; waits++) {
    try {
      return await call();
    } catch (error) {
      if (!(error instanceof CliError) || error.code !== "rate_limited" || waits >= WAITS)
        throw error;
      const seconds = Number(error.details.retryAfter);
      if (!(seconds >= 0 && seconds <= LONGEST_WAIT_SECONDS)) throw error;
      await new Promise((done) => setTimeout(done, seconds * 1000));
    }
  }
}

/** The parts of an entry list that `--all` reads. */
interface Page {
  now?: string;
  since: string;
  until?: string | null;
  entries: {
    id: string;
    type: string;
    at: string;
    endedAt: string | null;
    nursing?: { running: boolean };
  }[];
  more: boolean;
}

/** The page, or an error if a part is missing: a wrong page must not end the list early. */
function readPage(data: unknown): Page {
  const timed = (value: unknown) => typeof value === "string" && !Number.isNaN(Date.parse(value));
  if (
    !isObject(data) ||
    typeof data.more !== "boolean" ||
    !timed(data.since) ||
    !Array.isArray(data.entries) ||
    !data.entries.every(
      (entry) =>
        isObject(entry) &&
        typeof entry.id === "string" &&
        typeof entry.type === "string" &&
        timed(entry.at) &&
        (entry.endedAt === null || timed(entry.endedAt)) &&
        (entry.type !== "nursing" ||
          (isObject(entry.nursing) && typeof entry.nursing.running === "boolean")),
    )
  )
    throw noData();
  return data as unknown as Page;
}

/** A nap or a nursing feed that is still in progress. */
function running({ type, endedAt, nursing }: Page["entries"][number]): boolean {
  return (type === "sleep" && !endedAt) || nursing?.running === true;
}

/** Babia's answer has no data that a program can read, or not all of it. */
export function noData(): CliError {
  return new CliError(
    EXIT.unavailable,
    "no_data",
    "The answer from Babia does not have the data that this version of the CLI reads.",
    "Run the command without --all and --data-only, or update the CLI.",
    { outcomeUnknown: false },
  );
}

/**
 * Every entry of a range, newest first. Babia lists 200 in one call, before
 * `end`, and two entries can have the same time. So each page starts one
 * millisecond after the last entry of the page before it, and what comes twice
 * is dropped. A page that reaches now also has the naps and feeds in progress,
 * however old, so there they do not say how far the page went.
 */
export async function listAll(
  input: Record<string, unknown>,
  token: string,
): Promise<Pick<Page, "entries" | "more">> {
  const found = new Map<string, Page["entries"][number]>();
  const { hours: _, ...rest } = input;
  let first: Page | undefined;
  let end = Infinity;
  for (let next = input; ;) {
    const { data } = await patiently(() =>
      callTool("recent_entries", next, { token, readOnly: true }),
    );
    const page = readPage(data);
    first ??= page;
    for (const entry of page.entries) if (!found.has(entry.id)) found.set(entry.id, entry);
    if (!page.more) break;
    const past = page.until && page.now && Date.parse(page.until) < Date.parse(page.now);
    const reached = page.entries
      .filter((entry) => past || !running(entry))
      .map(({ at }) => Date.parse(at));
    const before = end;
    end = Math.min(...reached) + 1;
    if (!(end < before))
      throw new Error(
        "A whole page of entries has the same time, so the CLI cannot read the entries before it.",
      );
    next = { ...rest, start: first.since, end: new Date(end).toISOString() };
  }
  const entries = [...found.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  return { ...first, entries, more: false };
}
