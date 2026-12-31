/** The exit codes. They are part of the CLI's contract: add, never change. */
export const EXIT = {
  ok: 0,
  unexpected: 1,
  usage: 2,
  auth: 3,
  confirm: 4,
  refused: 5,
  rateLimit: 6,
  unavailable: 7,
} as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export class CliError extends Error {
  constructor(
    readonly exitCode: ExitCode,
    readonly code: string,
    message: string,
    /** What the caller can do about it, in one or two sentences. */
    readonly remediation: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export function usage(message: string, remediation: string, details?: Record<string, unknown>) {
  return new CliError(EXIT.usage, "usage", message, remediation, details);
}

/** Rows of an export that a reader does not know, together if they have the same problem. */
export interface Unread {
  count: number;
  entries: { type: string; problem: string; lines: number[] }[];
}

/** "Solids: unknown type (lines 2, 5)" */
export const unreadLines = ({ entries }: Unread): string[] =>
  entries.map(
    ({ type, problem, lines }) =>
      `${type}: ${problem} (${lines.length === 1 ? "line" : "lines"} ${lines.join(", ")})`,
  );

/** In a terminal, the reason for each wrong line. JSON has them in `lines` or `unread`. */
export function reasons({ lines, unread }: CliError["details"]): string {
  if (unread)
    return unreadLines(unread as Unread)
      .map((each) => `${each}\n`)
      .join("");
  if (!Array.isArray(lines)) return "";
  return (lines as { line: number; problems: string[] }[])
    .map(({ line, problems }) => `Line ${line}: ${problems.join(" ")}\n`)
    .join("");
}
