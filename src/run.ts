/**
 * How to run the CLI with no install. npm's name for the package differs from
 * the command, `babia`. The quiet flags matter: without them, Bun and npm write
 * their own lines to stderr, and the errors there are no longer JSON. For npx,
 * `--yes` must come last: npx reads the word after `--no-update-notifier` as its
 * value, and then takes `--version` and `--help` for itself.
 */
import pkg from "../package.json";

export const WITH_BUN = `bun x --silent --bun ${pkg.name}`;
export const WITH_BUN_ON_NODE = `bun x --silent ${pkg.name}`;
export const WITH_NPX = `npx --no-update-notifier --yes ${pkg.name}`;
