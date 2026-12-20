// MCP client connections of an org. Tokens and client secrets live in one sealed envelope per row; views never carry them.

import type { Deps } from "../app.ts";
import { sealerOf, dbOf } from "../auth/types.ts";
import { base64url, newId } from "../crypto/random.ts";

export type McpAuth = "none" | "bearer" | "oauth";
export type McpStatus = "ready" | "needs_auth" | "error";

export interface Secrets {
  bearer?: string;
  client_secret?: string;
  access_token?: string;
  refresh_token?: string;
}

export interface McpRow {
  id: string;
  org_id: string;
  name: string;
  url: string;
  auth: McpAuth;
  secrets: string | null;
  client_id: string | null;
  scope: string | null;
  issuer: string | null;
  authorization_endpoint: string | null;
  token_endpoint: string | null;
  expires_at: number | null;
  status: McpStatus;
  last_error: string | null;
  created_by: string | null;
  created_at: number;
}

export interface McpView {
  id: string;
  name: string;
  url: string;
  auth: McpAuth;
  status: McpStatus;
  scope: string | null;
  issuer: string | null;
  client_id: string | null;
  expires_at: number | null;
  last_error: string | null;
  created_at: number;
}

export const viewOf = (r: McpRow): McpView => ({
  id: r.id, name: r.name, url: r.url, auth: r.auth, status: r.status, scope: r.scope, issuer: r.issuer,
  client_id: r.client_id, expires_at: r.expires_at, last_error: r.last_error, created_at: r.created_at,
});

const secretContext = (id: string) => `mcp.secrets:${id}`;

function unb64url(s: string): Uint8Array {
  const b = s.replaceAll("-", "+").replaceAll("_", "/");
  return Uint8Array.from(atob(b + "=".repeat((4 - (b.length % 4)) % 4)), (c) => c.charCodeAt(0));
}

export async function sealSecrets(deps: Deps, id: string, s: Secrets): Promise<string> {
  return base64url(await (await sealerOf(deps)).seal(new TextEncoder().encode(JSON.stringify(s)), secretContext(id)));
}

export async function openSecrets(deps: Deps, row: McpRow): Promise<Secrets> {
  if (!row.secrets) return {};
  const plain = await (await sealerOf(deps)).open(unb64url(row.secrets), secretContext(row.id));
  return JSON.parse(new TextDecoder().decode(plain)) as Secrets;
}

export async function listConnections(deps: Deps, orgId: string): Promise<McpRow[]> {
  const db = await dbOf(deps);
  return db.all<McpRow & Record<string, unknown>>("SELECT * FROM mcp_connections WHERE org_id = ? ORDER BY created_at DESC", [orgId]);
}

export async function getConnection(deps: Deps, orgId: string, id: string): Promise<McpRow | null> {
  const db = await dbOf(deps);
  return db.first<McpRow & Record<string, unknown>>("SELECT * FROM mcp_connections WHERE id = ? AND org_id = ?", [id, orgId]);
}

export interface NewConnection {
  name: string;
  url: string;
  auth: McpAuth;
  secrets: Secrets;
  client_id: string | null;
  scope: string | null;
  created_by: string | null;
}

export async function createConnection(deps: Deps, orgId: string, n: NewConnection): Promise<McpRow> {
  const db = await dbOf(deps);
  const id = newId("mcp", deps.now());
  const status: McpStatus = n.auth === "oauth" ? "needs_auth" : "ready";
  const secrets = Object.keys(n.secrets).length ? await sealSecrets(deps, id, n.secrets) : null;
  await db.run(
    `INSERT INTO mcp_connections (id, org_id, name, url, auth, secrets, client_id, scope, status, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, orgId, n.name, n.url, n.auth, secrets, n.client_id, n.scope, status, n.created_by, deps.now()],
  );
  return (await getConnection(deps, orgId, id)) as McpRow;
}

export async function deleteConnection(deps: Deps, orgId: string, id: string): Promise<boolean> {
  const db = await dbOf(deps);
  return (await db.run("DELETE FROM mcp_connections WHERE id = ? AND org_id = ?", [id, orgId])).changes > 0;
}

export type Patch = Partial<Pick<McpRow, "client_id" | "scope" | "issuer" | "authorization_endpoint" | "token_endpoint" | "expires_at" | "status" | "last_error">> & { secrets?: Secrets };

const COLUMNS = ["client_id", "scope", "issuer", "authorization_endpoint", "token_endpoint", "expires_at", "status", "last_error"] as const;

export async function updateConnection(deps: Deps, row: McpRow, p: Patch): Promise<void> {
  const sets: string[] = [];
  const args: (string | number | null)[] = [];
  for (const k of COLUMNS) {
    if (p[k] === undefined) continue;
    sets.push(`${k} = ?`);
    args.push(p[k] as string | number | null);
  }
  if (p.secrets) {
    sets.push("secrets = ?");
    args.push(Object.keys(p.secrets).length ? await sealSecrets(deps, row.id, p.secrets) : null);
  }
  if (!sets.length) return;
  await (await dbOf(deps)).run(`UPDATE mcp_connections SET ${sets.join(", ")} WHERE id = ? AND org_id = ?`, [...args, row.id, row.org_id]);
}
