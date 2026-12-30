import http from "node:http";
import pkg from "../package.json";
import { CliError, EXIT } from "./errors.ts";

/**
 * `api.babia.app` serves only `/mcp`. Some assistants keep a key for that host
 * and not for babia.app, which they know as a connector.
 */
const DEFAULT_URL = "https://api.babia.app/mcp";
const PROTOCOL_VERSION = "2025-06-18";
const TIMEOUT_MS = 30_000;
/** The server's own words for a fault, as opposed to a refusal. */
const TOOL_FAILED_TEXT = "Babia couldn't complete that just now. Try again.";

const runtime = process.versions.bun
  ? `bun/${process.versions.bun}`
  : `node/${process.versions.node}`;
export const USER_AGENT = `babia-cli/${pkg.version} (${runtime}; ${process.platform}-${process.arch})`;

/** Where the key goes: Babia's hosts over https, or this computer for a test. */
export function endpoint(value = process.env.BABIA_URL): string {
  if (!value) return DEFAULT_URL;
  const url = URL.canParse(value) ? new URL(value) : null;
  const babia =
    url?.protocol === "https:" && (url.host === "api.babia.app" || url.host === "babia.app");
  const local =
    url?.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (!url || !(babia || local))
    throw new CliError(
      EXIT.usage,
      "bad_url",
      "BABIA_URL is not a Babia address, so the key was not sent.",
      "Remove BABIA_URL.",
    );
  return url.href;
}

/** True if this Node cannot use the proxy that the environment names. */
let proxyIgnored = false;

/** Bun's fetch reads HTTPS_PROXY by itself. Node's needs to be told. */
export function useProxy(): void {
  const named = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy"];
  if (process.versions.bun || !named.some((name) => process.env[name])) return;
  if (process.env.NODE_USE_ENV_PROXY === "1") return;
  const set = (http as { setGlobalProxyFromEnv?: () => unknown }).setGlobalProxyFromEnv;
  if (set) set();
  else proxyIgnored = true;
}

export interface ToolAnswer {
  data: unknown;
  text: string;
}

interface RpcMessage {
  id?: unknown;
  result?: {
    content?: { type: string; text?: string }[];
    structuredContent?: unknown;
    isError?: boolean;
  };
  error?: { message?: string; data?: { reason?: string; retryAfter?: number } };
}

/** The JSON-RPC answer, from a JSON body or from a stream of events. */
export function readAnswer(body: string, contentType: string): RpcMessage | null {
  const texts = contentType.includes("text/event-stream")
    ? body.split(/\r?\n\r?\n/).map((event) =>
        event
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => line.slice(5).replace(/^ /, ""))
          .join("\n"),
      )
    : [body];
  for (const text of texts) {
    if (!text.trim()) continue;
    try {
      const message = JSON.parse(text) as RpcMessage | null;
      if (message && (message.result || message.error)) return message;
    } catch {
      // Not JSON: a page from something between here and Babia.
    }
  }
  return null;
}

/**
 * One tool call, in one request. Nothing is sent a second time from here: a
 * call that got no answer may still have been saved.
 */
export async function callTool(
  name: string,
  input: unknown,
  { token, readOnly }: { token: string; readOnly: boolean },
): Promise<ToolAnswer> {
  const url = endpoint();
  const unavailable = (message: string, cause?: string) =>
    new CliError(
      EXIT.unavailable,
      "unavailable",
      message,
      readOnly
        ? "Try again in a minute."
        : "The change may have been saved. Run `babia entry list` and look for it before you try again.",
      { outcomeUnknown: !readOnly, ...(cause ? { cause } : {}) },
    );
  let headers: Headers;
  try {
    headers = new Headers({
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      "User-Agent": USER_AGENT,
    });
  } catch {
    // The runtime's own error can quote the key, so it is not passed on.
    throw new CliError(
      EXIT.auth,
      "bad_key",
      "The API key has a character that a request cannot carry.",
      "Copy the key again, with no line break or space in it.",
    );
  }
  let answer: Response;
  let body: string;
  try {
    answer = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: input },
      }),
      // A redirect could carry the key to another host.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    body = await answer.text();
  } catch (error) {
    const { cause, code, name: kind } = error as Error & { code?: string };
    const why = (cause as { code?: string } | undefined)?.code ?? code ?? kind;
    throw unavailable(
      proxyIgnored
        ? "There was no answer from Babia. This version of Node ignores HTTPS_PROXY: set NODE_USE_ENV_PROXY=1, or use Node 24.14 or later."
        : "There was no answer from Babia.",
      String(why),
    );
  }
  const message = readAnswer(body, answer.headers.get("content-type") ?? "");
  const said = message?.error?.message;
  const reason = message?.error?.data?.reason;
  if (answer.status === 401)
    throw new CliError(
      EXIT.auth,
      reason ?? "unauthorized",
      said ?? "Babia did not accept the API key.",
      "Ask the parent to make a new key in Babia, under Settings, Account, API keys.",
    );
  if (answer.status === 429) {
    const seconds =
      message?.error?.data?.retryAfter ?? (Number(answer.headers.get("retry-after")) || 60);
    throw new CliError(
      EXIT.rateLimit,
      reason ?? "rate_limited",
      said ?? "This key made too many calls.",
      `Nothing was saved by this call. Try again in ${seconds} seconds.`,
      { retryAfter: seconds },
    );
  }
  if (answer.status === 403)
    throw new CliError(
      EXIT.auth,
      "forbidden",
      said ?? "The request was refused before it reached Babia, or the key may not do this.",
      "If a proxy or a firewall is in use, allow api.babia.app.",
    );
  if (!answer.ok || !message) throw unavailable(said ?? `Babia answered with ${answer.status}.`);
  const text = (message.result?.content ?? [])
    .map((part) => part.text ?? "")
    .filter(Boolean)
    .join("\n");
  if (text === TOOL_FAILED_TEXT) throw unavailable(text);
  if (message.error || message.result?.isError)
    throw new CliError(
      EXIT.refused,
      "refused",
      said ?? text,
      "Nothing was saved. Read the message, correct the input or ask the parent, then try again.",
    );
  return { data: message.result?.structuredContent ?? null, text };
}
