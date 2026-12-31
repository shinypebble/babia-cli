/** A stand-in for Babia's `/mcp`, and a way to run the built CLI against it. */
import { join } from "node:path";

export const KEY = `babia_${"k".repeat(64)}`;
export const CLI = join(import.meta.dir, "../dist/babia.js");

/** The real programs: a version manager's wrapper needs a home folder. */
const RUNTIMES = {
  node: Bun.spawnSync(["node", "-p", "process.execPath"]).stdout.toString().trim(),
  bun: process.execPath,
};

export interface Seen {
  method: string;
  headers: Record<string, string>;
  body: {
    method: string;
    params: { name: string; arguments: Record<string, unknown> & { entries?: unknown[] } };
  };
}

export type Answer = (seen: Seen, count: number) => Response;

export const ok = (text: string, data: unknown = {}): Response => {
  const message = {
    jsonrpc: "2.0",
    id: 1,
    result: { content: [{ type: "text", text }], structuredContent: data },
  };
  return new Response(`event: message\ndata: ${JSON.stringify(message)}\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
};

export const refusedKey = (status: number, reason: string, retryAfter?: number): Response =>
  Response.json(
    {
      jsonrpc: "2.0",
      error: { code: -32000, message: `Refused: ${reason}.`, data: { reason, retryAfter } },
      id: null,
    },
    { status },
  );

export function fake(answer: Answer) {
  const seen: Seen[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const one = {
        method: request.method,
        headers: Object.fromEntries(request.headers),
        body: (await request.json()) as Seen["body"],
      };
      seen.push(one);
      return answer(one, seen.length);
    },
  });
  return { seen, url: `http://127.0.0.1:${server.port}/mcp`, stop: () => server.stop(true) };
}

export async function babia(
  runtime: "node" | "bun",
  args: string[],
  env: Record<string, string> = {},
  stdin = "",
  cwd?: string,
) {
  const child = Bun.spawn([RUNTIMES[runtime], CLI, ...args], {
    env: { HOME: "/nonexistent", ...env },
    stdin: new Blob([stdin]),
    ...(cwd ? { cwd } : {}),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { out, err, code };
}
