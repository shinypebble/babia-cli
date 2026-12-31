import { readFileSync } from "node:fs";
import { CliError, EXIT, usage } from "./errors.ts";
import { WITH_BUN } from "./run.ts";

const ITEM = { service: "babia-cli", name: "api-key" };
const HOW = `Set BABIA_TOKEN, pass --token-file, or run \`${WITH_BUN} auth login\`. A parent makes a key at https://babia.app/settings#api-keys, under API keys.`;

/** The system's keychain. Only Bun reads it; Node has no such API. */
function keychain() {
  return typeof Bun === "undefined" ? null : (Bun.secrets ?? null);
}

export interface Token {
  token: string;
  source: "BABIA_TOKEN" | "--token-file" | "keychain";
}

/**
 * The key, unchanged but for the spaces and line breaks around it. Its form is
 * not checked: a vault can hand out a stand-in and swap the key in later.
 */
export async function findToken(file: string | undefined): Promise<Token> {
  const fromEnv = process.env.BABIA_TOKEN?.trim();
  if (fromEnv) return { token: fromEnv, source: "BABIA_TOKEN" };
  if (file !== undefined) {
    let token: string;
    try {
      token = readFileSync(file, "utf8").trim();
    } catch (error) {
      throw new CliError(
        EXIT.auth,
        "token_file",
        `The token file could not be read (${(error as NodeJS.ErrnoException).code}).`,
        "Correct the path in --token-file.",
      );
    }
    if (!token) throw new CliError(EXIT.auth, "token_file", "The token file is empty.", HOW);
    return { token, source: "--token-file" };
  }
  const saved = await keychain()
    ?.get(ITEM)
    .catch(() => null);
  if (saved) return { token: saved, source: "keychain" };
  throw new CliError(EXIT.auth, "no_key", "There is no API key.", HOW);
}

function needKeychain() {
  const store = keychain();
  if (store) return store;
  throw usage(
    "Node cannot use the system's keychain.",
    `Run \`${WITH_BUN}\`, or use BABIA_TOKEN or --token-file.`,
  );
}

export async function saveToken(token: string): Promise<void> {
  const store = needKeychain();
  try {
    await store.set({ ...ITEM, value: token });
  } catch {
    throw new CliError(
      EXIT.auth,
      "no_keychain",
      "The key could not be saved, because this computer has no keychain that is open.",
      "Use BABIA_TOKEN or --token-file.",
    );
  }
}

export async function forgetToken(): Promise<boolean> {
  const store = needKeychain();
  try {
    return await store.delete(ITEM);
  } catch {
    throw new CliError(
      EXIT.auth,
      "no_keychain",
      "The keychain did not open, so the key may still be there.",
      "Unlock the keychain and try again, or revoke the key at https://babia.app/settings#api-keys, under API keys.",
    );
  }
}
