// RtCtl over plain HTTP to a runtime control API (/v1), for the standalone console. It replaces the two node
// bindings and the relay of the embedded mode with the same policy, enforced here:
//   op(req)          Authorization: Bearer <operator token>, OP_PATHS only
//   tenant(key, req) Authorization: Bearer <org tenant key>,  TENANT_PATHS only
// Only the listed request headers are forwarded; redirects are refused (a 3xx never carries the token on).

import { RuntimeError, RuntimeUnavailable, fromWire } from "../runtime/client.ts";
import type { CtlReq, CtlRes, RtCtl, WireRes } from "../runtime/types.ts";

// Keep in sync with sdk/rtctl/mod.ts (OP_PATHS / TENANT_PATHS); test/standalone/rtctl.test.ts compares them.
export const OP_PATHS = [
  "/v1/tenants", "/v1/tenants/*", "/v1/plans", "/v1/plans/*", "/v1/node/status", "/v1/node/config", "/v1/node/cache",
  "/v1/node/scheduler", "/v1/node/drain", "/v1/node/engines", "/v1/node/engines/deno", "/v1/node/engines/wasm", "/v1/node/series", "/v1/node/stats", "/v1/node/events", "/v1/node/backups",
  "/v1/node/backups/status", "/v1/version", "/v1/hosts", "/v1/hosts/*", "/v1/services/*/hosts/*", "/v1/telemetry/console",
  "/v1/telemetry/preview", "/v1/cluster", "/v1/cluster/*",
  "/v1/services/*/cluster/migrations", "/v1/services/*/cluster/migrations/*", "/v1/services/*/placement",
];
export const TENANT_PATHS = [
  "/v1/scratch", "/v1/services", "/v1/services/*", "/v1/projects", "/v1/projects/*", "/v1/keys", "/v1/keys/*",
  "/v1/tenants/*/usage", "/v1/me", "/v1/limits", "/v1/usage",
];
const glob = (p: string) => new RegExp("^" + p.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
const OP_RE = OP_PATHS.map(glob);
const TENANT_RE = TENANT_PATHS.map(glob);
const FWD_HEADERS = new Set(["if-match", "if-none-match", "accept", "last-event-id", "range", "if-range", "idempotency-key"]);
const KEY_RE = /^rtk_[A-Za-z0-9_-]{8,200}$/;
const CALL_TIMEOUT_MS = 60_000;

/** Same strict check as the SDK: no dot segments, escapes, empty segments or control characters. */
export function pathAllowed(scope: "op" | "tenant", path: string): boolean {
  if (typeof path !== "string" || !path.startsWith("/v1/") || path.length > 1024) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\\?#\s\x00-\x1f\x7f]/.test(path) || path.includes("//")) return false;
  let dec: string;
  try {
    dec = decodeURIComponent(path);
  } catch {
    return false;
  }
  // eslint-disable-next-line no-control-regex
  if (/%/.test(dec) || /[\\\x00-\x1f\x7f]/.test(dec)) return false;
  if (dec.split("/").slice(1).some((s) => s === "" || s === "." || s === "..")) return false;
  return (scope === "op" ? OP_RE : TENANT_RE).some((re) => re.test(path));
}

export interface Endpoint {
  /** Control-API origin, e.g. http://127.0.0.1:8081. */
  url: string;
  /** Operator (root) token, without the "Bearer " prefix. */
  token: string;
}

const isText = (ct: string) => ct === "" || ct.startsWith("text/") || /json|javascript|typescript|xml|event-stream|x-ndjson/.test(ct);

/** One control-API call; `auth` is the full bearer secret to send. */
export async function callControl(ep: Pick<Endpoint, "url">, auth: string, req: CtlReq, f: typeof fetch = fetch): Promise<CtlRes> {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers ?? {})) if (FWD_HEADERS.has(k.toLowerCase())) headers.set(k, v);
  headers.set("authorization", `Bearer ${auth}`);
  const url = new URL(req.path, ep.url);
  for (const [k, v] of Object.entries(req.query ?? {})) {
    if (v === undefined || v === "" || v === false) continue;
    url.searchParams.set(k, v === true ? "1" : String(v));
  }
  let body: BodyInit | undefined;
  if (req.body !== undefined && req.body !== null && req.method !== "GET" && req.method !== "HEAD") {
    const ct = req.contentType ?? (typeof req.body === "string" ? "text/plain" : "application/json");
    if (typeof req.body === "string" && /;\s*base64$/.test(ct)) {
      body = Buffer.from(req.body, "base64");
      headers.set("content-type", ct.replace(/;\s*base64$/, ""));
    } else {
      body = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
      headers.set("content-type", ct);
    }
  }
  let res: Response;
  try {
    res = await f(url, { method: req.method, headers, redirect: "manual", signal: AbortSignal.timeout(CALL_TIMEOUT_MS), ...(body !== undefined ? { body } : {}) });
  } catch (e) {
    throw new RuntimeUnavailable(`control API unreachable: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel();
    throw new RuntimeUnavailable(`control API answered a redirect (${res.status}); refused`);
  }
  const out: Record<string, string> = {};
  res.headers.forEach((v, k) => (out[k.toLowerCase()] = v));
  const w: WireRes = { status: res.status, headers: out };
  let text: string;
  if (isText((out["content-type"] ?? "").toLowerCase())) text = await res.text();
  else {
    text = Buffer.from(await res.arrayBuffer()).toString("base64");
    w.encoding = "base64";
  }
  return fromWire(w, text);
}

/** RtCtl for whatever runtime `endpoint()` names now; none connected answers RuntimeUnavailable. */
export function httpRtCtl(endpoint: () => Promise<Endpoint | null>, f: typeof fetch = fetch): RtCtl {
  const run = async (scope: "op" | "tenant", req: CtlReq, key?: string): Promise<CtlRes> => {
    if (!pathAllowed(scope, req.path)) throw new RuntimeError(403, "binding_denied", `path not allowed: ${req.path.slice(0, 200)}`);
    const ep = await endpoint();
    if (!ep) throw new RuntimeUnavailable("no runtime connected");
    if (scope === "tenant" && !KEY_RE.test(key ?? "")) throw new RuntimeError(400, "validation_failed", "tenant key required");
    return callControl(ep, scope === "op" ? ep.token : (key as string), req, f);
  };
  return { op: (req) => run("op", req), tenant: (key, req) => run("tenant", req, key) };
}
