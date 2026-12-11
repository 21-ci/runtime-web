// Per-org agent settings: an OpenAI-compatible endpoint, model, sealed API key and approval mode.

import type { Deps } from "../app.ts";
import { assertPublicHost } from "../auth/oauth.ts";
import { dbOf, sealerOf } from "../auth/types.ts";
import { invalid } from "../http/errors.ts";
import { gitHostAllowed, isGitTestOrigin } from "../git/provider.ts";

export type ApprovalMode = "manual" | "auto";

export interface AgentConfigView {
  base_url: string;
  model: string;
  has_key: boolean;
  approval_mode: ApprovalMode;
}

interface Row {
  org_id: string;
  base_url: string;
  model: string;
  key_sealed: Uint8Array | null;
  approval_mode: string;
  updated_at: number;
  [k: string]: unknown;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const keyContext = (orgId: string) => `agent.key:${orgId}`;

async function row(deps: Deps, orgId: string): Promise<Row | null> {
  return (await dbOf(deps)).first<Row>("SELECT * FROM agent_config WHERE org_id = ?", [orgId]);
}

const view = (r: Row | null): AgentConfigView =>
  r
    ? { base_url: r.base_url, model: r.model, has_key: r.key_sealed !== null, approval_mode: r.approval_mode === "auto" ? "auto" : "manual" }
    : { base_url: "", model: "", has_key: false, approval_mode: "manual" };

export async function getConfig(deps: Deps, orgId: string): Promise<AgentConfigView> {
  return view(await row(deps, orgId));
}

/** https, no credentials/query/fragment, and a host that is public as written. */
function parseBase(raw: unknown): URL | null {
  if (typeof raw !== "string" || raw.length > 255) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || raw.includes("?") || raw.includes("#")) return null;
    return gitHostAllowed(u) ? u : null;
  } catch {
    return null;
  }
}

/** Resolves the host too: a public name that points at a private address is refused. */
export async function assertEndpoint(deps: Deps, baseUrl: string): Promise<URL> {
  const u = parseBase(baseUrl);
  if (!u) throw invalid({ base_url: "not_public_https" });
  if (!isGitTestOrigin(u.origin)) {
    try {
      await assertPublicHost(deps, u.hostname.replace(/\.+$/, ""));
    } catch {
      throw invalid({ base_url: "not_public" });
    }
  }
  return u;
}

export async function putConfig(deps: Deps, orgId: string, b: Record<string, unknown>): Promise<AgentConfigView> {
  const cur = await row(deps, orgId);
  const fields: Record<string, string> = {};
  const baseUrl = b.base_url === undefined ? (cur?.base_url ?? "") : b.base_url;
  const model = b.model === undefined ? (cur?.model ?? "") : b.model;
  if (typeof baseUrl !== "string" || !parseBase(baseUrl)) fields.base_url = "not_public_https";
  if (typeof model !== "string" || !model.trim() || model.length > 200) fields.model = "required";
  if (b.approval_mode !== undefined && b.approval_mode !== "manual" && b.approval_mode !== "auto") fields.approval_mode = "not_one_of";
  if (b.api_key !== undefined && (typeof b.api_key !== "string" || b.api_key.length > 4096 || /[\s\0]/.test(b.api_key))) fields.api_key = "invalid_format"; // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_api_key -- a request field name, not a secret
  if (Object.keys(fields).length) throw invalid(fields);
  await assertEndpoint(deps, baseUrl as string);
  const originChanged = !!cur?.base_url && parseBase(cur.base_url)?.origin !== parseBase(baseUrl as string)?.origin;
  const newKey = typeof b.api_key === "string" && b.api_key !== "";
  if (originChanged && cur?.key_sealed && !newKey) throw invalid({ api_key: "required_on_endpoint_change" });
  const key = newKey
    ? await (await sealerOf(deps)).seal(enc.encode(b.api_key as string), keyContext(orgId))
    : b.api_key === ""
      ? null
      : (cur?.key_sealed ?? null);
  const mode = (b.approval_mode as ApprovalMode | undefined) ?? (cur?.approval_mode === "auto" ? "auto" : "manual");
  await (await dbOf(deps)).run(
    `INSERT INTO agent_config (org_id, base_url, model, key_sealed, approval_mode, updated_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (org_id) DO UPDATE SET base_url = excluded.base_url, model = excluded.model, key_sealed = excluded.key_sealed,
       approval_mode = excluded.approval_mode, updated_at = excluded.updated_at`,
    [orgId, baseUrl as string, (model as string).trim(), key, mode, deps.now()],
  );
  return getConfig(deps, orgId);
}

export interface AgentSecrets extends AgentConfigView {
  api_key: string | null;
}

/** The config with its key opened; only the chat client calls this. Null when nothing is configured. */
export async function openConfig(deps: Deps, orgId: string): Promise<AgentSecrets | null> {
  const r = await row(deps, orgId);
  if (!r) return null;
  const api_key = r.key_sealed ? dec.decode(await (await sealerOf(deps)).open(r.key_sealed, keyContext(orgId))) : null;
  return { ...view(r), api_key };
}
