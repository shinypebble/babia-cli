import { Validator } from "@cfworker/json-schema";
import type { Schema } from "./commands.ts";

/** Better words for some of the library's messages. */
const PLAIN: Record<string, string> = {
  "False boolean schema.": "This is not a known field.",
  'String does not match format "date-time".':
    "This is not a time with a UTC offset, such as 2026-01-05T15:00:00-06:00.",
};

/** What is wrong with `input`, in short lines; empty if nothing is. */
export function problems(schema: Schema, input: unknown): string[] {
  // 1e999 reads as Infinity, and would go out as null.
  let endless = false;
  JSON.stringify(input, (_, value: unknown) => {
    if (typeof value === "number" && !Number.isFinite(value)) endless = true;
    return value;
  });
  if (endless) return ["A number is too large."];
  const { valid, errors } = new Validator(schema as object, "2020-12", false).validate(input);
  if (valid) return [];
  // A parent object repeats what its field says, so keep the deepest places.
  const places = errors.map((error) => error.instanceLocation);
  const deepest = errors.filter(
    (error) => !places.some((place) => place.startsWith(`${error.instanceLocation}/`)),
  );
  // A time breaks its pattern and its format at once, and the pattern says less.
  const timed = new Set(
    deepest.filter(({ keyword }) => keyword === "format").map((error) => error.instanceLocation),
  );
  const told = deepest.filter(
    (error) => error.keyword !== "pattern" || !timed.has(error.instanceLocation),
  );
  const lines = told.map((error) => {
    const field = error.instanceLocation.replace(/^#\/?/, "").replaceAll("/", ".");
    const words =
      PLAIN[error.error] ??
      error.error.replace("Instance does not have required property", "Needs");
    return field ? `${field}: ${words}` : words;
  });
  return [...new Set(lines)];
}
