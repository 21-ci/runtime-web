// OAuth for MCP connections (MCP authorization spec): protected-resource metadata (RFC 9728), authorization-server
// metadata (RFC 8414), dynamic client registration (RFC 7591), authorization code + PKCE S256, `resource` (RFC 8707).
//
// State: a random 32-byte `state` is set in the __Host-rtw_mcp_oauth cookie (binds the browser) and keys
// `mcp-oauth:<state>` in KV (TTL 600 s, single use) with the org, connection, user and PKCE verifier. The callback needs
// both, a live session of that same user, and (when the server sends `iss`, RFC 9207) the issuer it was started with.

import type { Deps } from "../app.ts";
import { audit } from "../audit/audit.ts";
import { validUrl } from "../auth/oauth.ts";
import { sessionCookie, lookupSession } from "../auth/session.ts";
import { dbOf } from "../auth/types.ts";
import { constantTimeEqual, sha256 } from "../crypto/hash.ts";
import { base64url, randomToken } from "../crypto/random.ts";
import { clearCookie, getCookie, mcpOauthCookieName, setCookie } from "../http/cookies.ts";
import { badRequest } from "../http/errors.ts";
import { getOrg, type Org } from "../orgs/orgs.ts";
import { checkUrl, parseJson, send } from "./net.ts";
import { getConnection, openSecrets, updateConnection, type McpRow } from "./store.ts";

export const MCP_STATE_TTL_SECONDS = 600;
const CLIENT_NAME = "21cloud console";

interface StoredState {
  org_id: string;
  conn_id: string;
  user_id: string;
  verifier: string;
  issuer: string;
}

const mode = (deps: Deps) => ({ insecure: deps.config.insecureCookies });
export const redirectUri = (deps: Deps) => `${deps.config.origin}/api/mcp/oauth/callback`;
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

interface ServerMeta {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint: string | null;
  scopes: string | null;
}

async function getMeta(deps: Deps, url: string): Promise<Record<string, unknown> | null> {
  try {
    const r = await send(deps, url, { headers: { accept: "application/json" } }, "discovery");
    return r.status === 200 ? parseJson(r) : null;
  } catch {
    return null;
  }
}

/** Finds the authorization server of an MCP URL and checks its metadata. */
export async function discover(deps: Deps, mcpUrl: string): Promise<ServerMeta> {
  const u = new URL(mcpUrl);
  const path = u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, "");
  const prm = (await getMeta(deps, `${u.origin}/.well-known/oauth-protected-resource${path}`)) ?? (await getMeta(deps, `${u.origin}/.well-known/oauth-protected-resource`));
  const servers = Array.isArray(prm?.authorization_servers) ? prm.authorization_servers : [];
  const issuer = (str(servers[0]) ?? u.origin).replace(/\/+$/, "");
  await checkUrl(deps, issuer, "issuer");
  const iu = new URL(issuer);
  const ipath = iu.pathname === "/" ? "" : iu.pathname;
  const md =
    (await getMeta(deps, `${iu.origin}/.well-known/oauth-authorization-server${ipath}`)) ??
    (await getMeta(deps, `${iu.origin}/.well-known/openid-configuration${ipath}`));
  const fail = (why: string) => badRequest("oauth_discovery_failed", `authorization server: ${why}`);
  if (!md) throw fail("no metadata found");
  if (str(md.issuer)?.replace(/\/+$/, "") !== issuer) throw fail("issuer mismatch");
  const authorization_endpoint = str(md.authorization_endpoint);
  const token_endpoint = str(md.token_endpoint);
  const registration_endpoint = str(md.registration_endpoint);
  const dev = deps.config.insecureCookies;
  for (const e of [authorization_endpoint, token_endpoint, registration_endpoint]) {
    if (e !== null && !validUrl(e, dev)) throw fail("endpoints must be https");
  }
  if (!authorization_endpoint || !token_endpoint) throw fail("missing endpoints");
  const methods = md.code_challenge_methods_supported;
  if (!Array.isArray(methods) || !methods.includes("S256")) throw fail("PKCE S256 is not supported");
  const sc = Array.isArray(prm?.scopes_supported) ? prm.scopes_supported.filter((x): x is string => typeof x === "string") : [];
  return { issuer, authorization_endpoint, token_endpoint, registration_endpoint, scopes: sc.length ? sc.join(" ") : null };
}

async function register(deps: Deps, endpoint: string): Promise<{ client_id: string; client_secret?: string }> {
  const r = await send(deps, endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: CLIENT_NAME,
      redirect_uris: [redirectUri(deps)],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
  }, "registration_endpoint");
  const b = parseJson(r);
  const client_id = str(b?.client_id);
  if (r.status >= 300 || !client_id) throw badRequest("oauth_registration_failed", "the server refused to register this client; enter a client id");
  const client_secret = str(b?.client_secret);
  return { client_id, ...(client_secret ? { client_secret } : {}) };
}

/** Starts authorization: returns the provider URL and the Set-Cookie binding this browser. */
export async function startAuthorize(deps: Deps, row: McpRow, userId: string): Promise<{ location: string; setCookie: string }> {
  const meta = await discover(deps, row.url);
  const secrets = await openSecrets(deps, row);
  let clientId = row.client_id;
  if (!clientId) {
    if (!meta.registration_endpoint) throw badRequest("client_id_required", "this server has no client registration; enter a client id");
    const reg = await register(deps, meta.registration_endpoint);
    clientId = reg.client_id;
    if (reg.client_secret) secrets.client_secret = reg.client_secret;
  }
  await updateConnection(deps, row, {
    client_id: clientId, issuer: meta.issuer, authorization_endpoint: meta.authorization_endpoint, token_endpoint: meta.token_endpoint,
    ...(row.scope === null && meta.scopes ? { scope: meta.scopes } : {}), secrets,
  });
  const state = randomToken(32);
  const verifier = randomToken(32);
  const st: StoredState = { org_id: row.org_id, conn_id: row.id, user_id: userId, verifier, issuer: meta.issuer };
  await deps.storage.kv.set(`mcp-oauth:${state}`, st, { ttlSeconds: MCP_STATE_TTL_SECONDS });
  const q = new URLSearchParams({
    response_type: "code", client_id: clientId, redirect_uri: redirectUri(deps), state,
    code_challenge: base64url(await sha256(verifier)), code_challenge_method: "S256", resource: row.url,
  });
  const scope = row.scope ?? meta.scopes;
  if (scope) q.set("scope", scope);
  const sep = meta.authorization_endpoint.includes("?") ? "&" : "?";
  return {
    location: `${meta.authorization_endpoint}${sep}${q.toString()}`,
    setCookie: setCookie(mcpOauthCookieName(mode(deps)), state, { ...mode(deps), maxAgeSeconds: MCP_STATE_TTL_SECONDS }),
  };
}

interface Tokens {
  access_token: string;
  refresh_token?: string;
  expires_at: number | null;
  scope?: string;
}

async function tokenRequest(deps: Deps, row: McpRow, form: Record<string, string>): Promise<Tokens> {
  if (!row.token_endpoint || !row.client_id) throw badRequest("not_authorized", "connection is not authorized");
  const secrets = await openSecrets(deps, row);
  const body = new URLSearchParams({ ...form, client_id: row.client_id, resource: row.url });
  if (secrets.client_secret) body.set("client_secret", secrets.client_secret);
  const r = await send(deps, row.token_endpoint, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body,
  }, "token_endpoint");
  const b = parseJson(r);
  const access = str(b?.access_token);
  if (r.status >= 300 || !access || (str(b?.token_type) ?? "bearer").toLowerCase() !== "bearer") {
    throw badRequest("token_request_failed", `token endpoint refused the request (${str(b?.error) ?? r.status})`);
  }
  const ttl = typeof b?.expires_in === "number" && b.expires_in > 0 ? b.expires_in : null;
  const refresh = str(b?.refresh_token);
  const scope = str(b?.scope);
  return { access_token: access, expires_at: ttl ? deps.now() + ttl * 1000 : null, ...(refresh ? { refresh_token: refresh } : {}), ...(scope ? { scope } : {}) };
}

async function storeTokens(deps: Deps, row: McpRow, t: Tokens): Promise<void> {
  const secrets = await openSecrets(deps, row);
  secrets.access_token = t.access_token;
  if (t.refresh_token) secrets.refresh_token = t.refresh_token;
  await updateConnection(deps, row, { secrets, expires_at: t.expires_at, status: "ready", last_error: null, ...(t.scope ? { scope: t.scope } : {}) });
}

/** A usable access token, refreshed when it expires within a minute. Null when the user must authorize again. */
export async function accessToken(deps: Deps, row: McpRow): Promise<string | null> {
  const secrets = await openSecrets(deps, row);
  if (!secrets.access_token) return null;
  if (row.expires_at === null || row.expires_at - deps.now() > 60_000) return secrets.access_token;
  if (!secrets.refresh_token) return null;
  try {
    const t = await tokenRequest(deps, row, { grant_type: "refresh_token", refresh_token: secrets.refresh_token });
    await storeTokens(deps, row, t);
    return t.access_token;
  } catch (e) {
    await updateConnection(deps, row, { status: "needs_auth", last_error: e instanceof Error ? e.message : "refresh failed" });
    return null;
  }
}

export interface CallbackResult {
  /** Path (without basePath) to redirect to. */
  location: string;
  clearCookie: string;
}

/** Finishes authorization. Every failure is a redirect back to the settings page; only storage faults throw. */
export async function finishAuthorize(deps: Deps, req: Request, url: URL): Promise<CallbackResult> {
  const clear = clearCookie(mcpOauthCookieName(mode(deps)), mode(deps));
  const back = (org: string, q: string) => ({ location: `/${org}/settings/mcp?${q}`, clearCookie: clear });
  const cookieState = getCookie(req, mcpOauthCookieName(mode(deps))) ?? "";
  const qState = url.searchParams.get("state") ?? "";
  if (!cookieState || !qState || !constantTimeEqual(cookieState, qState)) return { location: "/", clearCookie: clear };
  const key = `mcp-oauth:${cookieState}`;
  const st = await deps.storage.kv.get<StoredState>(key);
  await deps.storage.kv.delete(key);
  if (!st) return { location: "/", clearCookie: clear };
  const db = await dbOf(deps);
  const org: Org | null = await getOrg(db, st.org_id);
  if (!org) return { location: "/", clearCookie: clear };
  const sc = sessionCookie(deps.config, req);
  const cur = sc ? await lookupSession(db, deps.now(), sc) : null;
  if (!cur || cur.user.id !== st.user_id) return { location: "/", clearCookie: clear };
  const row = await getConnection(deps, st.org_id, st.conn_id);
  if (!row) return back(org.slug, "error=not_found");
  const fail = async (code: string) => {
    await updateConnection(deps, row, { status: "needs_auth", last_error: code });
    return back(org.slug, `error=${code}`);
  };
  const iss = url.searchParams.get("iss");
  if (iss !== null && iss.replace(/\/+$/, "") !== st.issuer) return fail("issuer_mismatch");
  const code = url.searchParams.get("code");
  if (url.searchParams.get("error") || !code) return fail("authorization_denied");
  try {
    const t = await tokenRequest(deps, row, { grant_type: "authorization_code", code, redirect_uri: redirectUri(deps), code_verifier: st.verifier });
    await storeTokens(deps, row, t);
  } catch {
    return fail("token_request_failed");
  }
  await audit(deps, { actor: { userId: cur.user.id }, orgId: org.id, action: "mcp.authorize", target: row.id, detail: { name: row.name } });
  return back(org.slug, `connected=${row.id}`);
}
