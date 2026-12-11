// The instance's GitHub App: its id and sealed private key and webhook secret live in `settings`. Installation
// tokens are short-lived (1h) and minted from an RS256 app JWT; they are cached in memory until shortly
// before they expire and never stored.

import { createSign } from "node:crypto";
import type { Deps } from "../app.ts";
import { dbOf, sealerOf } from "../auth/types.ts";
import { base64url, randomToken } from "../crypto/random.ts";
import { AppError } from "../http/errors.ts";
import { verifyWebhook } from "../hooks/verify.ts";

const API = "https://api.github.com";
const KEY = "github_app";
const KEY_CTX = "github_app.private_key";
const SECRET_CTX = "github_app.webhook_secret"; // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret -- a field name or encryption context label, not a secret
const CLIENT_SECRET_CTX = "github_app.client_secret"; // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret -- a field name or encryption context label, not a secret
const SKEW_MS = 60_000;
const enc = new TextEncoder();
const dec = new TextDecoder();

type D = Pick<Deps, "storage" | "config" | "now" | "fetch">;

interface Stored {
  app_id: string;
  slug: string;
  key_sealed: string | null;
  secret_sealed: string | null;
  client_id?: string;
  client_secret_sealed?: string | null;
}

export interface GithubAppView {
  app_id: string;
  slug: string;
  has_private_key: boolean;
  has_webhook_secret: boolean;
  client_id: string;
  has_client_secret: boolean;
}

const fetchOf = (deps: Pick<Deps, "fetch">): typeof fetch => deps.fetch ?? globalThis.fetch.bind(globalThis);

async function stored(deps: D): Promise<Stored | null> {
  const r = await (await dbOf(deps)).first<{ value: string }>("SELECT value FROM settings WHERE key = ?", [KEY]);
  return r ? (JSON.parse(r.value) as Stored) : null;
}

export async function getGithubApp(deps: D): Promise<GithubAppView> {
  const s = await stored(deps);
  return {
    app_id: s?.app_id ?? "",
    slug: s?.slug ?? "",
    has_private_key: !!s?.key_sealed,
    has_webhook_secret: !!s?.secret_sealed,
    client_id: s?.client_id ?? "",
    has_client_secret: !!s?.client_secret_sealed,
  };
}

const fromB64 = (s: string) => new Uint8Array(Buffer.from(s, "base64url"));

export async function putGithubApp(
  deps: D,
  b: { app_id: string; slug: string; private_key?: string; webhook_secret?: string; client_id?: string; client_secret?: string },
): Promise<GithubAppView> {
  const cur = await stored(deps);
  const s = await sealerOf(deps);
  const next: Stored = {
    app_id: b.app_id,
    slug: b.slug,
    key_sealed: cur?.key_sealed ?? null,
    secret_sealed: cur?.secret_sealed ?? null,
    client_id: b.client_id ?? cur?.client_id ?? "",
    client_secret_sealed: cur?.client_secret_sealed ?? null,
  };
  if (b.private_key !== undefined) next.key_sealed = base64url(await s.seal(enc.encode(b.private_key), KEY_CTX));
  if (b.webhook_secret !== undefined) next.secret_sealed = base64url(await s.seal(enc.encode(b.webhook_secret), SECRET_CTX)); // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret -- a field name or encryption context label, not a secret
  if (b.client_secret !== undefined) next.client_secret_sealed = base64url(await s.seal(enc.encode(b.client_secret), CLIENT_SECRET_CTX)); // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret -- a field name or encryption context label, not a secret
  await (await dbOf(deps)).run(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    [KEY, JSON.stringify(next)],
  );
  cache.clear();
  return getGithubApp(deps);
}

const notConfigured = () => new AppError(409, "github_app_not_configured", "the GitHub App is not configured");

async function open(deps: D, sealed: string, ctx: string): Promise<string> {
  return dec.decode(await (await sealerOf(deps)).open(fromB64(sealed), ctx));
}

/** App JWT: RS256, iat backdated for clock drift, 9 minutes (GitHub allows up to 10). */
export async function appJwt(deps: D): Promise<string> {
  const s = await stored(deps);
  if (!s?.app_id || !s.key_sealed) throw notConfigured();
  const pem = await open(deps, s.key_sealed, KEY_CTX);
  const now = Math.floor(deps.now() / 1000);
  const part = (o: unknown) => base64url(enc.encode(JSON.stringify(o)));
  const head = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: now - 60, exp: now + 540, iss: s.app_id })}`;
  const sig = createSign("RSA-SHA256").update(head).sign(pem);
  return `${head}.${base64url(new Uint8Array(sig))}`;
}

async function gh(deps: D, path: string, auth: string, init: RequestInit = {}): Promise<unknown> {
  const res = await fetchOf(deps)(`${API}${path}`, {
    ...init,
    redirect: "error",
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${auth}`, "user-agent": "runtime-web", "x-github-api-version": "2022-11-28" },
  });
  if (!res.ok) throw new AppError(502, "github_unavailable", `GitHub answered ${res.status}`);
  return res.json();
}

const cache = new Map<string, { token: string; exp: number }>();

/** A token for one installation; cached until a minute before it expires. */
export async function installationToken(deps: D, id: string): Promise<string> {
  const hit = cache.get(id);
  if (hit && hit.exp - SKEW_MS > deps.now()) return hit.token;
  const jwt = await appJwt(deps);
  const out = (await gh(deps, `/app/installations/${encodeURIComponent(id)}/access_tokens`, jwt, { method: "POST" })) as { token?: string; expires_at?: string };
  if (typeof out.token !== "string" || typeof out.expires_at !== "string") throw new AppError(502, "github_unavailable", "bad token answer");
  cache.set(id, { token: out.token, exp: Date.parse(out.expires_at) });
  return out.token;
}

const STATE_TTL_S = 600;

/** The GitHub URL where an org admin installs the App; `state` binds the redirect back to this org and user. */
export async function startConnect(deps: D, orgId: string, userId: string): Promise<{ url: string }> {
  const s = await stored(deps);
  if (!s?.slug) throw notConfigured();
  const state = randomToken(32);
  await deps.storage.kv.set(`ghinst:${state}`, { org_id: orgId, user_id: userId }, { ttlSeconds: STATE_TTL_S });
  return { url: `https://github.com/apps/${encodeURIComponent(s.slug)}/installations/new?state=${state}` };
}

/**
 * Completes GitHub's setup redirect: the one-time state names the org and user, and the installation must
 * exist for this App. Returns the org id bound. An installation bound to another org is refused.
 */
export async function completeConnect(deps: D, userId: string, installationId: string, state: string, code: string): Promise<string> {
  const key = `ghinst:${state}`;
  const st = state ? await deps.storage.kv.get<{ org_id: string; user_id: string }>(key) : null;
  if (!st || st.user_id !== userId) throw new AppError(400, "github_state_invalid", "the connect link is invalid or expired");
  await deps.storage.kv.delete(key);
  if (!code) throw new AppError(400, "github_code_required", "GitHub user authorization code is required");
  const userToken = await exchangeCode(deps, code);
  if (!(await userHasInstallation(deps, userToken, installationId))) {
    throw new AppError(403, "github_installation_forbidden", "this GitHub user has no access to that installation");
  }
  const inst = (await gh(deps, `/app/installations/${encodeURIComponent(installationId)}`, await appJwt(deps))) as { account?: { login?: string } | null };
  const db = await dbOf(deps);
  const cur = await db.first<{ org_id: string }>("SELECT org_id FROM github_installations WHERE installation_id = ?", [installationId]);
  if (cur && cur.org_id !== st.org_id) throw new AppError(409, "github_installation_bound", "this installation belongs to another org");
  if (!cur) {
    await db.run("INSERT INTO github_installations (installation_id, org_id, account, created_by, created_at) VALUES (?, ?, ?, ?, ?)", [installationId, st.org_id, inst.account?.login ?? "", userId, deps.now()]);
  }
  return st.org_id;
}

async function exchangeCode(deps: D, code: string): Promise<string> {
  const s = await stored(deps);
  if (!s?.client_id || !s.client_secret_sealed) throw new AppError(409, "github_app_not_configured", "the GitHub App OAuth client is not configured");
  const res = await fetchOf(deps)("https://github.com/login/oauth/access_token", {
    method: "POST",
    redirect: "error",
    headers: { accept: "application/json", "content-type": "application/json", "user-agent": "runtime-web" },
    body: JSON.stringify({ client_id: s.client_id, client_secret: await open(deps, s.client_secret_sealed, CLIENT_SECRET_CTX), code }),
  });
  if (!res.ok) throw new AppError(502, "github_unavailable", `GitHub answered ${res.status}`);
  const out = (await res.json()) as { access_token?: string };
  if (typeof out.access_token !== "string" || !out.access_token) throw new AppError(403, "github_installation_forbidden", "GitHub rejected the authorization code");
  return out.access_token;
}

async function userHasInstallation(deps: D, userToken: string, installationId: string): Promise<boolean> {
  for (let page = 1; page <= 10; page++) {
    const out = (await gh(deps, `/user/installations?per_page=100&page=${page}`, userToken)) as { installations?: { id?: number | string }[] };
    const items = out.installations ?? [];
    if (items.some((i) => String(i.id) === installationId)) return true;
    if (items.length < 100) return false;
  }
  return false;
}

/** Whether an installation is bound to this org. */
export async function installationInOrg(deps: D, orgId: string, id: string): Promise<boolean> {
  return !!(await (await dbOf(deps)).first("SELECT 1 AS x FROM github_installations WHERE installation_id = ? AND org_id = ?", [id, orgId]));
}

export async function assertInstallationInOrg(deps: D, orgId: string, id: string): Promise<void> {
  if (!(await installationInOrg(deps, orgId, id))) throw new AppError(404, "not_found", "not found");
}

/** Installations bound to the org. */
export async function listInstallations(deps: D, orgId: string): Promise<{ id: string; account: string }[]> {
  const rows = await (await dbOf(deps)).all<{ installation_id: string; account: string }>("SELECT installation_id, account FROM github_installations WHERE org_id = ? ORDER BY created_at", [orgId]);
  return rows.map((r) => ({ id: r.installation_id, account: r.account }));
}

export async function listInstallationRepos(deps: D, orgId: string, id: string): Promise<{ full_name: string; default_branch: string; private: boolean }[]> {
  await assertInstallationInOrg(deps, orgId, id);
  const token = await installationToken(deps, id);
  const out = (await gh(deps, "/installation/repositories?per_page=100", token)) as {
    repositories?: { full_name: string; default_branch: string; private: boolean }[];
  };
  return (out.repositories ?? []).map((r) => ({ full_name: r.full_name, default_branch: r.default_branch, private: r.private }));
}

/** Checks an App webhook's X-Hub-Signature-256 over the raw body with the configured secret. */
export async function verifyAppWebhook(deps: D, headers: Headers, raw: Uint8Array): Promise<boolean> {
  const s = await stored(deps);
  if (!s?.secret_sealed) return false;
  return verifyWebhook("github", headers, raw, await open(deps, s.secret_sealed, SECRET_CTX));
}
