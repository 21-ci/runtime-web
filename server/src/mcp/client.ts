// Calls an MCP server over Streamable HTTP: initialize, initialized, tools/list. The credential is read here and never returned.

import type { Deps } from "../app.ts";
import { send, type Reply } from "./net.ts";
import { accessToken } from "./oauth.ts";
import { openSecrets, updateConnection, type McpRow } from "./store.ts";

const PROTOCOL = "2025-06-18";

export interface TestResult {
  ok: boolean;
  error?: string;
  server?: { name: string | null; version: string | null };
  protocol?: string | null;
  tools?: { name: string; description: string | null }[];
}

function rpc(r: Reply): Record<string, unknown> | null {
  const take = (s: string) => {
    try {
      const v: unknown = JSON.parse(s);
      return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  };
  if ((r.headers.get("content-type") ?? "").includes("text/event-stream")) {
    for (const line of r.text.split("\n")) if (line.startsWith("data:")) { const v = take(line.slice(5).trim()); if (v && "result" in v) return v; }
    return null;
  }
  return take(r.text);
}

export async function testConnection(deps: Deps, row: McpRow): Promise<TestResult> {
  const secrets = await openSecrets(deps, row);
  const token = row.auth === "bearer" ? (secrets.bearer ?? null) : row.auth === "oauth" ? await accessToken(deps, row) : null;
  if (row.auth !== "none" && !token) {
    return { ok: false, error: row.auth === "oauth" ? "authorization required" : "no token set" };
  }
  const headers: Record<string, string> = {
    "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": PROTOCOL,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  const post = (body: unknown, extra: Record<string, string> = {}) => send(deps, row.url, { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) });
  try {
    const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "21cloud-console", version: "1" } } });
    if (init.status === 401 || init.status === 403) {
      if (row.auth === "oauth") await updateConnection(deps, row, { status: "needs_auth", last_error: "server rejected the token" });
      return { ok: false, error: `server answered ${init.status}` };
    }
    const hello = rpc(init);
    const result = hello?.result as Record<string, unknown> | undefined;
    if (init.status >= 300 || !result) return { ok: false, error: `initialize failed (${init.status})` };
    const sid = init.headers.get("mcp-session-id");
    const extra = sid ? { "mcp-session-id": sid } : {};
    await post({ jsonrpc: "2.0", method: "notifications/initialized" }, extra);
    const list = rpc(await post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, extra));
    const tools = Array.isArray((list?.result as { tools?: unknown } | undefined)?.tools) ? ((list?.result as { tools: Record<string, unknown>[] }).tools) : [];
    const info = result.serverInfo as Record<string, unknown> | undefined;
    await updateConnection(deps, row, { status: "ready", last_error: null });
    return {
      ok: true,
      server: { name: typeof info?.name === "string" ? info.name : null, version: typeof info?.version === "string" ? info.version : null },
      protocol: typeof result.protocolVersion === "string" ? result.protocolVersion : null,
      tools: tools.slice(0, 100).map((t) => ({ name: String(t.name ?? ""), description: typeof t.description === "string" ? t.description.slice(0, 300) : null })),
    };
  } catch (e) {
    const error = e instanceof Error ? e.message : "request failed";
    await updateConnection(deps, row, { status: "error", last_error: error.slice(0, 300) });
    return { ok: false, error };
  }
}
