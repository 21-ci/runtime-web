// The standalone console's runtime connection: control-API origin + operator token, kept server-side.
// The token is sealed (AES-GCM, RTWEB_SEAL_KEY) in the settings table, or comes from the environment
// (RTWEB_RUNTIME_URL + RTWEB_RUNTIME_TOKEN[_FILE]), in which case the UI cannot change it.

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { Deps } from "../app.ts";
import { dbOf, sealerOf } from "../auth/types.ts";
import { AppError, conflict, invalid } from "../http/errors.ts";
import type { RuntimeConnector, RuntimeStatus, RuntimeView } from "../runtime/connection.ts";
import { isPrivateAddress, type Resolve } from "./egress.ts";
import { callControl, type Endpoint } from "./rtctl.ts";

const SETTING = "runtime.connection";
const SEAL_CONTEXT = "runtime.connection.token";
/** Health answers are reused this long, so a busy console does not probe the runtime per request. */
const HEALTH_TTL_MS = 15_000;

export interface ConnectorOptions {
  deps: Pick<Deps, "storage" | "config" | "now">;
  /** Connection fixed by the environment; the UI may not change it. */
  fromEnv?: Endpoint | null;
  /** Transport for probes (tests); the console's own runtime traffic is never egress-guarded. */
  fetch?: typeof fetch;
  resolve?: Resolve;
}

export interface StandaloneConnector extends RuntimeConnector {
  /** The connected endpoint, token included: server-side use only (RtCtl). */
  endpoint(): Promise<Endpoint | null>;
  /** Origin of the connected runtime, for the egress allowlist; null before load or when none. */
  origin(): string | null;
}

/** Origin of a runtime control-API URL; throws 422 for anything but a bare http(s) origin. */
export async function normalizeRuntimeUrl(raw: unknown, resolve: Resolve = (h) => lookup(h, { all: true })): Promise<string> {
  const bad = (msg: string) => invalid({ url: msg });
  if (typeof raw !== "string" || raw.length > 2048) throw bad("enter the runtime control API URL");
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw bad("not a valid URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw bad("use an http:// or https:// URL");
  if (u.username || u.password) throw bad("credentials do not belong in the URL; use the token field");
  if (u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) throw bad("use the bare origin, e.g. https://rt.example.com:8081");
  if (u.protocol === "http:") {
    // Plain http only where the token cannot cross a public network: loopback or a private address.
    const host = u.hostname.replace(/^\[|\]$/g, "");
    const addrs = isIP(host) ? [host] : await resolve(host).then((a) => a.map((x) => x.address), () => []);
    if (!addrs.length || !addrs.every(isPrivateAddress)) throw bad("a public runtime must use https://");
  }
  return u.origin;
}

function parseToken(raw: unknown): string {
  const t = typeof raw === "string" ? raw.trim().replace(/^Bearer\s+/i, "") : "";
  if (!/^[\x21-\x7e]{8,4096}$/.test(t)) throw invalid({ token: "enter the runtime operator token" });
  return t;
}

/** Version + token check: GET /v1/version, then one operator-scoped read (GET /v1/node/status). */
export async function probeRuntime(ep: Endpoint, f: typeof fetch = fetch): Promise<{ status: RuntimeStatus; version?: string }> {
  try {
    const v = await callControl(ep, ep.token, { method: "GET", path: "/v1/version" }, f);
    if (v.status === 401 || v.status === 403) return { status: "unauthorized" };
    if (v.status !== 200) return { status: "unreachable" };
    const version = (v.body as { version?: unknown } | null)?.version;
    const s = await callControl(ep, ep.token, { method: "GET", path: "/v1/node/status" }, f);
    if (s.status === 401 || s.status === 403) return { status: "unauthorized" };
    if (s.status < 200 || s.status > 299) return { status: "unreachable" };
    return typeof version === "string" ? { status: "ok", version } : { status: "ok" };
  } catch {
    return { status: "unreachable" };
  }
}

export function standaloneConnector(o: ConnectorOptions): StandaloneConnector {
  const { deps } = o;
  const f = o.fetch ?? fetch;
  let current: Endpoint | null | undefined = o.fromEnv ?? undefined; // undefined: not loaded yet
  let health: { status: RuntimeStatus; version?: string; at: number } | null = null;
  let probing: Promise<void> | null = null;

  const load = async (): Promise<Endpoint | null> => {
    if (current !== undefined) return current;
    const row = await (await dbOf(deps)).first<{ value: string }>("SELECT value FROM settings WHERE key = ?", [SETTING]);
    if (!row) return (current = null);
    const v = JSON.parse(row.value) as { url: string; token: string };
    const plain = await (await sealerOf(deps)).open(Buffer.from(v.token, "base64"), SEAL_CONTEXT);
    return (current = { url: v.url, token: new TextDecoder().decode(plain) });
  };

  const managed = () => {
    if (o.fromEnv) throw conflict("runtime_managed_by_env", "the runtime connection is set by RTWEB_RUNTIME_URL; change it there");
  };

  const viewOf = (ep: Endpoint | null): RuntimeView => {
    if (!ep) return { connected: false, status: "unconfigured", mode: "standalone" };
    const v: RuntimeView = { connected: true, url: ep.url, status: health?.status ?? "unreachable", mode: "standalone" };
    if (health?.version) v.version = health.version;
    if (health) v.checkedAt = new Date(health.at).toISOString();
    return v;
  };

  return {
    endpoint: load,
    origin: () => current?.url ?? null,
    async view() {
      const ep = await load();
      if (ep && (!health || deps.now() - health.at > HEALTH_TTL_MS)) {
        probing ??= probeRuntime(ep, f)
          .then((h) => void (current === ep && (health = { ...h, at: deps.now() })))
          .finally(() => (probing = null));
        await probing;
      }
      return viewOf(ep);
    },
    async connect(rawUrl, rawToken) {
      managed();
      const ep = { url: await normalizeRuntimeUrl(rawUrl, o.resolve), token: parseToken(rawToken) };
      const h = await probeRuntime(ep, f);
      if (h.status === "unauthorized") throw new AppError(422, "runtime_unauthorized", "the runtime refused this token");
      if (h.status !== "ok") throw new AppError(422, "runtime_unreachable", "no runtime control API answered at this URL");
      const sealed = await (await sealerOf(deps)).seal(new TextEncoder().encode(ep.token), SEAL_CONTEXT);
      const value = JSON.stringify({ url: ep.url, token: Buffer.from(sealed).toString("base64") });
      await (await dbOf(deps)).run(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [SETTING, value],
      );
      current = ep;
      health = { ...h, at: deps.now() };
      return viewOf(ep);
    },
    async disconnect() {
      managed();
      await (await dbOf(deps)).run("DELETE FROM settings WHERE key = ?", [SETTING]);
      current = null;
      health = null;
      return viewOf(null);
    },
  };
}
