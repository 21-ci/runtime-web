// The console as an MCP server: `POST /mcp` (Streamable HTTP, one JSON-RPC message per POST, JSON replies).
//
// Auth is an org token (`Authorization: Bearer rtw_…`, created under Settings → Tokens): its scopes and
// projects decide what every tool may do, because each tool is the same service function the console's
// own routes and agent call, run under the token's subject. Failed tokens are limited per client IP.
// Not offered: deleting things and writing secret values (tokens may only list secret names).

import type { Deps } from "../app.ts";
import * as A from "../apps/service.ts";
import { redacted } from "../agent/actions.ts";
import { TOOLS, type Tool } from "../agent/tools.ts";
import { audit } from "../audit/audit.ts";
import { IP_FAILURE_LIMIT, isBlocked, rateLimited, recordFailure } from "../auth/ratelimit.ts";
import { dbOf } from "../auth/types.ts";
import { sha256Hex } from "../crypto/hash.ts";
import { authenticateBearer, bearerOf, bearerSecret } from "../keys/bearer.ts";
import { AppError, forbidden } from "../http/errors.ts";
import type { Router, RequestContext } from "../http/router.ts";
import { errorBody } from "../http/errors.ts";
import { orgAccess } from "../orgs/members.ts";
import { rt } from "../runtime/errors.ts";

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;
const SERVER_NAME = "21cloud-console";
const INSTRUCTIONS =
  "Manage the Projects, environments, Apps, domains and deploys of one org of the 21 Cloud console. Start with " +
  "list_projects and list_apps. Only what the token's scopes allow works. Secret values are write-only and not offered.";

const HIDDEN = new Set(["set_env_vars"]);
type Args = Record<string, unknown>;

const MIGRATIONS: Tool = {
  name: "get_migrations",
  description: "List an App's applied and pending data migrations.",
  parameters: { type: "object", properties: { app: { type: "string", description: "App slug" } }, required: ["app"], additionalProperties: false },
  write: false,
  run: (c, a) => A.migrations(c, typeof a.app === "string" ? a.app : ""),
  summary: (a) => `Migrations of ${String(a.app)}`,
};

const tools: Tool[] = [...TOOLS.filter((t) => !t.name.startsWith("delete_") && !HIDDEN.has(t.name)), MIGRATIONS];
const toolByName = new Map(tools.map((t) => [t.name, t]));

const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const reply = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

function authFailure(e: AppError): Response {
  const h: Record<string, string> = {};
  if (e.status === 401) h["www-authenticate"] = 'Bearer error="invalid_token"';
  const ra = e.details?.retry_after;
  if (e.status === 429 && typeof ra === "number") h["retry-after"] = String(ra);
  return reply(errorBody(e), e.status, h);
}

/** Verifies the bearer; failures count against the client IP (30 per 15 minutes, then 429 without a lookup). */
async function authenticate(deps: Deps, ctx: RequestContext) {
  const kv = deps.storage.kv;
  const key = `rl:mcp:${await sha256Hex(ctx.clientIp ?? "unknown")}`;
  if (await isBlocked(kv, key, IP_FAILURE_LIMIT)) throw rateLimited();
  const secret = bearerSecret(ctx.req);
  try {
    if (secret === null) throw new AppError(401, "unauthenticated", "Authorization: Bearer <token> required");
    const t = await authenticateBearer(deps, ctx, secret);
    return t;
  } catch (e) {
    if (e instanceof AppError && e.status === 401) await recordFailure(kv, key);
    throw e;
  }
}

async function call(deps: Deps, ctx: RequestContext, id: unknown, params: Args): Promise<unknown> {
  const tool = toolByName.get(String(params.name));
  if (!tool) return rpcError(id, -32602, `unknown tool ${String(params.name)}`);
  const args = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? (params.arguments as Args) : {};
  const user = (ctx.state.user as Parameters<typeof bearerOf>[0]);
  const db = await dbOf(deps);
  const t = bearerOf(user);
  const row = t ? await db.first<{ slug: string }>("SELECT slug FROM orgs WHERE id = ?", [t.orgId]) : null;
  if (!row) throw forbidden();
  const { org, subject, actor } = await orgAccess(deps, user, row.slug);
  const cli = await A.orgClient(deps, org);
  const text = (v: unknown, isError: boolean) => ({
    jsonrpc: "2.0",
    id,
    result: { content: [{ type: "text", text: JSON.stringify(v ?? null) }], isError },
  });
  const record = (status: "done" | "failed", error?: string) =>
    tool.write
      ? audit(deps, {
          actor,
          orgId: org.id,
          action: "mcp.tool.call",
          target: String(args.app ?? args.project ?? args.slug ?? ""),
          detail: { via: "mcp", tool: tool.name, status, args: redacted(tool, args), ...(error ? { error } : {}) },
        })
      : undefined;
  try {
    const out = await rt(() => tool.run({ deps, org, sub: subject, actor, cli }, args));
    await record("done");
    return text(out, false);
  } catch (e) {
    if (e instanceof AppError) {
      await record("failed", `${e.code}: ${e.message}`);
      return text(errorBody(e).error, true);
    }
    throw e;
  }
}

export function registerMcpServer(r: Router, deps: Deps): void {
  r.post("/mcp", async (ctx) => {
    let principal;
    try {
      principal = await authenticate(deps, ctx);
    } catch (e) {
      if (e instanceof AppError) return authFailure(e);
      throw e;
    }
    if (principal.envs.length > 0) return reply(errorBody(forbidden("forbidden", "tokens limited to environments cannot use MCP")), 403);
    let msg: Args;
    try {
      const v: unknown = JSON.parse(await ctx.req.text());
      if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
      msg = v as Args;
    } catch {
      return reply(rpcError(null, -32700, "a request body is one JSON-RPC message object"), 400);
    }
    const id = msg.id;
    const method = typeof msg.method === "string" ? msg.method : "";
    const params = msg.params && typeof msg.params === "object" && !Array.isArray(msg.params) ? (msg.params as Args) : {};
    if (id === undefined) return new Response(null, { status: 202 });
    try {
      switch (method) {
        case "initialize": {
          const want = String(params.protocolVersion ?? "");
          const version = (PROTOCOL_VERSIONS as readonly string[]).includes(want) ? want : PROTOCOL_VERSIONS[0];
          return reply({
            jsonrpc: "2.0",
            id,
            result: { protocolVersion: version, capabilities: { tools: { listChanged: false } }, serverInfo: { name: SERVER_NAME, version: deps.version }, instructions: INSTRUCTIONS },
          });
        }
        case "ping":
          return reply({ jsonrpc: "2.0", id, result: {} });
        case "tools/list":
          return reply({
            jsonrpc: "2.0",
            id,
            result: { tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.parameters, annotations: { readOnlyHint: !t.write } })) },
          });
        case "tools/call":
          return reply(await call(deps, ctx, id, params));
        default:
          return reply(rpcError(id, -32601, `method not found: ${method}`));
      }
    } catch (e) {
      if (e instanceof AppError) return authFailure(e);
      throw e;
    }
  });
  const notAllowed = () => reply(rpcError(null, -32601, "this endpoint takes POST only"), 405, { allow: "POST" });
  r.get("/mcp", notAllowed);
}
