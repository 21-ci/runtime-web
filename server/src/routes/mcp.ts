// MCP connections of an org (admin-only: action tokens.manage, session auth only; API tokens are refused by the router).
// OAuth callback: GET /api/mcp/oauth/callback (state cookie + KV state + same-user session).

import type { Deps } from "../app.ts";
import { audit } from "../audit/audit.ts";
import { authOf, requireSession } from "../auth/middleware.ts";
import { conflict, invalid, notFound } from "../http/errors.ts";
import { json, noContent, readJson } from "../http/json.ts";
import type { Handler, Router } from "../http/router.ts";
import { orgAccess } from "../orgs/members.ts";
import { testConnection } from "../mcp/client.ts";
import { checkUrl } from "../mcp/net.ts";
import { finishAuthorize, startAuthorize } from "../mcp/oauth.ts";
import { createConnection, deleteConnection, getConnection, listConnections, updateConnection, viewOf, type McpAuth, type McpRow } from "../mcp/store.ts";

const AUTHS: readonly McpAuth[] = ["none", "bearer", "oauth"];
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u;

export function registerMcp(r: Router, deps: Deps): void {
  const route = (h: (org: { id: string; slug: string }, actor: { userId: string }, ctx: Parameters<Handler>[0]) => Promise<Response>): Handler =>
    requireSession(deps, async (ctx) => {
      const { user } = authOf(ctx);
      const { org, actor } = await orgAccess(deps, user, ctx.params.org ?? "", "tokens.manage");
      return h(org, { userId: actor.userId ?? user.id }, ctx);
    });
  const conn = async (orgId: string, id: string): Promise<McpRow> => (await getConnection(deps, orgId, id)) ?? Promise.reject(notFound());
  const base = "/api/orgs/:org/mcp/connections";

  r.get(base, route(async (org) => json({ items: (await listConnections(deps, org.id)).map(viewOf) })));

  r.post(base, route(async (org, actor, ctx) => {
    const b = await readJson(ctx.req);
    const fields: Record<string, string> = {};
    const name = typeof b.name === "string" ? b.name.trim() : "";
    if (!NAME.test(name)) fields.name = "invalid";
    if (!AUTHS.includes(b.auth as McpAuth)) fields.auth = "invalid";
    const opt = (k: string, max: number): string | null => {
      const v = b[k];
      if (v === undefined || v === null || v === "") return null;
      if (typeof v !== "string" || v.length > max) fields[k] = "invalid";
      return typeof v === "string" ? v : null;
    };
    const bearer = opt("bearer_token", 4096);
    const clientId = opt("client_id", 512);
    const clientSecret = opt("client_secret", 4096);
    const scope = opt("scope", 1024);
    if (b.auth === "bearer" && !bearer) fields.bearer_token = "required";
    if (typeof b.url !== "string") fields.url = "required";
    if (Object.keys(fields).length) throw invalid(fields);
    const url = await checkUrl(deps, b.url as string, "url");
    if ((await listConnections(deps, org.id)).some((c) => c.name === name)) throw conflict("name_taken", "a connection with this name exists");
    const auth = b.auth as McpAuth;
    const row = await createConnection(deps, org.id, {
      name, url, auth, client_id: auth === "oauth" ? clientId : null, scope: auth === "oauth" ? scope : null, created_by: actor.userId,
      secrets: { ...(auth === "bearer" && bearer ? { bearer } : {}), ...(auth === "oauth" && clientSecret ? { client_secret: clientSecret } : {}) },
    });
    await audit(deps, { actor, orgId: org.id, action: "mcp.create", target: row.id, detail: { name, auth, host: new URL(url).host } });
    return json(viewOf(row), 201);
  }));

  r.delete(`${base}/:id`, route(async (org, actor, ctx) => {
    const id = ctx.params.id ?? "";
    if (!(await deleteConnection(deps, org.id, id))) throw notFound();
    await audit(deps, { actor, orgId: org.id, action: "mcp.delete", target: id });
    return noContent();
  }));

  r.post(`${base}/:id/authorize`, route(async (org, actor, ctx) => {
    const row = await conn(org.id, ctx.params.id ?? "");
    if (row.auth !== "oauth") throw invalid({ auth: "not_oauth" });
    const out = await startAuthorize(deps, row, actor.userId);
    return json({ location: out.location }, 200, { "set-cookie": out.setCookie });
  }));

  r.post(`${base}/:id/disconnect`, route(async (org, actor, ctx) => {
    const row = await conn(org.id, ctx.params.id ?? "");
    await updateConnection(deps, row, { secrets: {}, expires_at: null, status: row.auth === "oauth" ? "needs_auth" : row.status, last_error: null });
    await audit(deps, { actor, orgId: org.id, action: "mcp.disconnect", target: row.id });
    return json(viewOf((await conn(org.id, row.id))));
  }));

  r.post(`${base}/:id/test`, route(async (org, _a, ctx) => {
    const row = await conn(org.id, ctx.params.id ?? "");
    const out = await testConnection(deps, row);
    return json({ ...out, connection: viewOf(await conn(org.id, row.id)) });
  }));

  r.get("/api/mcp/oauth/callback", async (ctx) => {
    const out = await finishAuthorize(deps, ctx.req, ctx.url);
    const h = new Headers({ location: `${ctx.basePath}${out.location}`, "cache-control": "no-store" });
    h.append("set-cookie", out.clearCookie);
    return new Response(null, { status: 302, headers: h });
  });
}
