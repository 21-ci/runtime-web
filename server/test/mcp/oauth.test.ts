import { describe, expect, it } from "vitest";
import { world, type World } from "../apps/helpers.ts";
import { sha256 } from "../../src/crypto/hash.ts";
import { base64url } from "../../src/crypto/random.ts";

const HOST = "https://203.0.113.10";
const MCP = `${HOST}/mcp`;
const BASE = "/api/orgs/acme/mcp/connections";

async function setup() {
  const w: World = await world();
  const seen = { tokenForms: [] as URLSearchParams[], mcpAuth: [] as (string | null)[], iss: HOST };
  w.app.deps.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    const json = (b: unknown) => Response.json(b);
    if (url.startsWith(`${HOST}/.well-known/oauth-protected-resource`)) return json({ resource: MCP, authorization_servers: [HOST] });
    if (url.startsWith(`${HOST}/.well-known/oauth-authorization-server`)) {
      return json({ issuer: HOST, authorization_endpoint: `${HOST}/authorize`, token_endpoint: `${HOST}/token`, registration_endpoint: `${HOST}/register`, code_challenge_methods_supported: ["S256"] });
    }
    if (url === `${HOST}/register`) return json({ client_id: "cid-1" });
    if (url === `${HOST}/token`) {
      seen.tokenForms.push(new URLSearchParams(String(init.body)));
      return json({ access_token: "ACCESS-SECRET", refresh_token: "REFRESH-SECRET", token_type: "Bearer", expires_in: 3600 });
    }
    if (url === MCP) {
      seen.mcpAuth.push(new Headers(init.headers).get("authorization"));
      const b = JSON.parse(String(init.body)) as { id?: number; method: string };
      if (b.method === "initialize") return json({ jsonrpc: "2.0", id: b.id, result: { protocolVersion: "2025-06-18", serverInfo: { name: "demo", version: "1" } } });
      if (b.method === "tools/list") return json({ jsonrpc: "2.0", id: b.id, result: { tools: [{ name: "ping", description: "d" }] } });
      return new Response(null, { status: 202 });
    }
    return new Response("unexpected " + url, { status: 500 });
  }) as typeof fetch;
  return { w, seen };
}

let n = 0;
async function start(w: World) {
  const created = await w.admin.call("POST", BASE, { name: `demo${n++}`, url: MCP, auth: "oauth" });
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: string };
  const res = await w.admin.call("POST", `${BASE}/${id}/authorize`);
  expect(res.status).toBe(200);
  const { location } = (await res.json()) as { location: string };
  const q = new URL(location).searchParams;
  const cookie = (res.headers.getSetCookie()[0] as string).split(";")[0] as string;
  return { id, q, cookie };
}

const callback = (w: World, qs: string, cookie?: string) =>
  w.app.call("GET", `/api/mcp/oauth/callback?${qs}`, { headers: { cookie: [w.admin.cookie, cookie].filter(Boolean).join("; ") } });

describe("MCP OAuth", () => {
  it("authorizes with PKCE S256, binds state to the browser, exchanges once and never exposes tokens", async () => {
    const { w, seen } = await setup();
    const { q, cookie } = await start(w);
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("resource")).toBe(MCP);
    expect(q.get("client_id")).toBe("cid-1");
    expect(q.get("redirect_uri")).toBe("https://console.test/api/mcp/oauth/callback");
    const state = q.get("state") as string;
    expect(state.length).toBeGreaterThanOrEqual(43);
    expect(cookie.endsWith(`=${state}`)).toBe(true);

    // No cookie, or someone else's state: no exchange.
    await callback(w, `code=c&state=${state}`);
    expect(seen.tokenForms).toHaveLength(0);
  });

  it("callback with the right cookie sends the verifier, stores sealed tokens, and the state is single use", async () => {
    const { w, seen } = await setup();
    const { id, q, cookie } = await start(w);
    const state = q.get("state") as string;
    const ok = await callback(w, `code=abc&state=${state}`, cookie);
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).toBe(`/acme/settings/mcp?connected=${id}`);
    const form = seen.tokenForms[0] as URLSearchParams;
    expect(form.get("code")).toBe("abc");
    expect(base64url(await sha256(form.get("code_verifier") as string))).toBe(q.get("code_challenge"));

    await callback(w, `code=abc&state=${state}`, cookie);
    expect(seen.tokenForms).toHaveLength(1);

    const list = await (await w.admin.call("GET", BASE)).text();
    expect(list).not.toContain("ACCESS-SECRET");
    expect(list).toContain('"status":"ready"');
    const row = await w.app.deps.storage.db.first<{ secrets: string }>("SELECT secrets FROM mcp_connections WHERE id = ?", [id]);
    expect(row?.secrets).toBeTruthy();
    expect(row?.secrets).not.toContain("ACCESS");

    const test = (await (await w.admin.call("POST", `${BASE}/${id}/test`)).json()) as { ok: boolean; tools: { name: string }[] };
    expect(test.ok).toBe(true);
    expect(test.tools[0]?.name).toBe("ping");
    expect(seen.mcpAuth.every((a) => a === "Bearer ACCESS-SECRET")).toBe(true);
  });

  it("rejects a mismatched cookie state and a mismatched issuer", async () => {
    const { w, seen } = await setup();
    const a = await start(w);
    await callback(w, `code=x&state=${a.q.get("state")}`, a.cookie.replace(/=.*/, "=other"));
    expect(seen.tokenForms).toHaveLength(0);
    const b = await start(w);
    const res = await callback(w, `code=x&state=${b.q.get("state")}&iss=https%3A%2F%2Fevil.example`, b.cookie);
    expect(res.headers.get("location")).toContain("error=issuer_mismatch");
    expect(seen.tokenForms).toHaveLength(0);
  });

  it("refuses private and non-https MCP URLs", async () => {
    const { w } = await setup();
    for (const url of ["http://203.0.113.10/mcp", "https://127.0.0.1/mcp", "https://user:pw@203.0.113.10/mcp"]) {
      const res = await w.admin.call("POST", BASE, { name: "bad", url, auth: "none" });
      expect(res.status, url).toBe(400);
    }
  });
});
