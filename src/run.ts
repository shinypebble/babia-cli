/** How to run the CLI with no install. npm's name for the package differs from the command, `babia`. */
import pkg from "../package.json";

export const WITH_BUN = `bun x --bun ${pkg.name}`;
export const WITH_BUN_ON_NODE = `bun x ${pkg.name}`;
export const WITH_NPX = `npx --yes ${pkg.name}`;
