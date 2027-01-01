/** The value of a table's own key, so a word such as "constructor" is unknown too. */
export const lookup = <T>(table: Record<string, T>, key: string | undefined): T | undefined =>
  key !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;

/** What a reader cannot read, with its place in the export. */
export class ParseError extends Error {
  constructor(
    /** Goes into the CLI's output, so it never has the parent's words. */
    readonly problem: string,
    readonly file: string,
    /** From 1. */
    readonly line: number,
    readonly text: string,
  ) {
    super(`${file}:${line}: ${problem}\n  ${text}`);
    this.name = "ParseError";
  }
}

/** An export has more text or more rows than the program that reads it takes. */
export class TooLargeError extends ParseError {
  override name = "TooLargeError";
}
