// The console as an MCP server: POST /mcp with an org token.
import { describe, expect, it } from "vitest";
import { IP_FAILURE_LIMIT } from "../../src/auth/ratelimit.ts";
import { APPS, createApp, world, type World } from "../apps/helpers.ts";

async function mint(w: World, body: Record<string, unknown>): Promise<string> {
  const res = await w.admin.call("POST", "/api/orgs/acme/tokens", { name: "mcp", ...body });
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { secret: string }).secret;
}

const rpc = (w: World, token: string | null, body: unknown) =>
  w.app.call("POST", "/mcp", { body, headers: token ? { authorization: `Bearer ${token}` } : {} });

describe("POST /mcp", () => {
  it("is 401 without a valid token, and 429 after repeated failures", async () => {
    const w = await world();
    const none = await rpc(w, null, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toContain("Bearer");
    for (let i = 0; i < IP_FAILURE_LIMIT; i++) await rpc(w, "rtw_wrong", { jsonrpc: "2.0", id: 1, method: "ping" });
    expect((await rpc(w, "rtw_wrong", { jsonrpc: "2.0", id: 1, method: "ping" })).status).toBe(429);
  });

  it("initializes, lists tools without delete/secret-write tools, and runs one", async () => {
    const w = await world();
    await createApp(w.admin);
    const t = await mint(w, { scopes: ["services:read"] });
    const init = (await (await rpc(w, t, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json()) as { result: { protocolVersion: string; serverInfo: { name: string } } };
    expect(init.result.protocolVersion).toBe("2025-06-18");
    const list = (await (await rpc(w, t, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json()) as { result: { tools: { name: string }[] } };
    const names = list.result.tools.map((x) => x.name);
    expect(names).toContain("list_apps");
    expect(names).toContain("get_migrations");
    expect(names.filter((n) => n.startsWith("delete_") || n === "set_env_vars")).toEqual([]);
    const out = (await (await rpc(w, t, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_apps", arguments: {} } })).json()) as { result: { isError: boolean; content: { text: string }[] } };
    expect(out.result.isError).toBe(false);
    expect(out.result.content[0]?.text).toContain("hello");
    // Scopes still bind: a read-only token cannot create.
    const denied = (await (await rpc(w, t, { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "create_project", arguments: { slug: "x" } } })).json()) as { result: { isError: boolean } };
    expect(denied.result.isError).toBe(true);
    expect((await rpc(w, t, { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    void APPS;
  });
  it("audits write tools, allowed or denied, and nothing for reads", async () => {
    const w = await world();
    await createApp(w.admin);
    const rw = await mint(w, { scopes: ["services:read", "services:write"] });
    const ro = await mint(w, { scopes: ["services:read"] });
    const call = (t: string, name: string, args: Record<string, unknown>) =>
      rpc(w, t, { jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args } });
    await call(ro, "list_apps", {});
    const denied = (await (await call(ro, "create_project", { slug: "nope" })).json()) as { result: { isError: boolean } };
    expect(denied.result.isError).toBe(true);
    await call(rw, "update_app", { app: "missing", patch: { name: "x" } });
    const ok = (await (await call(rw, "update_app", { app: "hello", patch: { name: "Renamed" } })).json()) as { result: { isError: boolean } };
    expect(ok.result.isError).toBe(false);
    const rows = await w.app.deps.storage.db.all<{ data: string }>("SELECT data FROM audit WHERE action = 'mcp.tool.call' ORDER BY ts");
    const seen = rows.map((r) => JSON.parse(r.data) as { via: string; tool: string; status: string });
    expect(seen.every((r) => r.via === "mcp" && ["create_project", "update_app"].includes(r.tool))).toBe(true);
    expect(seen.map((r) => r.status)).toEqual(["failed", "failed", "done"]);
  });

  it("answers malformed, unknown and non-POST requests with protocol errors", async () => {
    const w = await world();
    const t = await mint(w, { scopes: ["services:read"] });
    const raw = await w.app.call("POST", "/mcp", { body: "[1]", headers: { authorization: `Bearer ${t}` } });
    expect(raw.status).toBe(400);
    const unknown = (await (await rpc(w, t, { jsonrpc: "2.0", id: 1, method: "nope" })).json()) as { error: { code: number } };
    expect(unknown.error.code).toBe(-32601);
    const tool = (await (await rpc(w, t, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "nope" } })).json()) as { error: { code: number } };
    expect(tool.error.code).toBe(-32602);
    expect(((await (await rpc(w, t, { jsonrpc: "2.0", id: 3, method: "ping" })).json()) as { result: unknown }).result).toEqual({});
    const get = await w.app.call("GET", "/mcp", { headers: { authorization: `Bearer ${t}` } });
    expect(get.status).toBe(405);
  });
});
