/** What a reader cannot read, with its place in the export. */
export class ParseError extends Error {
  constructor(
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
