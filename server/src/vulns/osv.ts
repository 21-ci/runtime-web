// OSV lookups. querybatch answers only ids, so each new id is fetched once for its severity and fix. Both
// answers are cached for 6 hours in vuln_cache. Only npm packages with a resolved version are asked about:
// OSV has no jsr or url ecosystem.

import { readCapped } from "../git/provider.ts";
import type { Db } from "../storage/types.ts";
import { depKey, type Dep } from "./deps.ts";

export type Severity = "low" | "medium" | "high" | "critical";

export interface Finding {
  id: string;
  aliases: string[];
  severity: Severity;
  summary: string;
  fixed_in: string[];
  url: string;
}

export const OSV_BATCH = "https://api.osv.dev/v1/querybatch";
export const OSV_VULN = "https://api.osv.dev/v1/vulns/";
export const CACHE_TTL_MS = 6 * 3_600_000;
const MAX_BODY = 2_000_000;
const TIMEOUT_MS = 8_000;
const CHUNK = 500;
const MAX_NEW_VULNS = 200;

type Fetch = typeof fetch;
interface Env {
  db: Db;
  now: () => number;
  fetch: Fetch;
}

async function readJson(res: Response): Promise<unknown> {
  if (!res.ok || !res.body) throw new Error(`osv http_${res.status}`);
  const raw = await readCapped(res.body, MAX_BODY);
  if (!raw) throw new Error("osv too_large");
  return JSON.parse(new TextDecoder().decode(raw));
}

async function cached<T>(env: Env, key: string): Promise<T | null> {
  const row = await env.db.first<{ value: string; fetched_at: number }>("SELECT value, fetched_at FROM vuln_cache WHERE key = ?", [key]);
  if (!row || env.now() - row.fetched_at >= CACHE_TTL_MS) return null;
  return JSON.parse(row.value) as T;
}

const store = (env: Env, key: string, v: unknown) =>
  env.db.run(
    "INSERT INTO vuln_cache (key, value, fetched_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at",
    [key, JSON.stringify(v), env.now()],
  );

const scoreSeverity = (n: number): Severity => (n >= 9 ? "critical" : n >= 7 ? "high" : n >= 4 ? "medium" : "low");

const roundUp = (x: number) => {
  const i = Math.round(x * 100000);
  return i % 10000 === 0 ? i / 100000 : (Math.floor(i / 10000) + 1) / 10;
};

/** CVSS v3.x base score from a vector string; null when it is not a parseable v3 vector. */
export function cvss3(vector: string): number | null {
  if (!/^CVSS:3\.[01]\//.test(vector)) return null;
  const m = Object.fromEntries(vector.split("/").slice(1).map((p) => p.split(":") as [string, string]));
  const AV = { N: 0.85, A: 0.62, L: 0.55, P: 0.2 }[m.AV as string];
  const AC = { L: 0.77, H: 0.44 }[m.AC as string];
  const UI = { N: 0.85, R: 0.62 }[m.UI as string];
  const changed = m.S === "C";
  if (m.S !== "C" && m.S !== "U") return null;
  const PR = (changed ? { N: 0.85, L: 0.68, H: 0.5 } : { N: 0.85, L: 0.62, H: 0.27 })[m.PR as string];
  const cia = (k: string) => ({ H: 0.56, L: 0.22, N: 0 })[m[k] as string];
  const [C, I, A] = [cia("C"), cia("I"), cia("A")];
  const metrics = [AV, AC, UI, PR, C, I, A];
  if (metrics.some((v) => v === undefined)) return null;
  const [av, ac, ui, pr, c, i, a] = metrics as [number, number, number, number, number, number, number];
  const iss = 1 - (1 - c) * (1 - i) * (1 - a);
  const impact = changed ? 7.52 * (iss - 0.029) - 3.25 * (iss - 0.02) ** 15 : 6.42 * iss;
  const expl = 8.22 * av * ac * pr * ui;
  if (impact <= 0) return 0;
  return roundUp(Math.min(changed ? 1.08 * (impact + expl) : impact + expl, 10));
}

interface OsvVuln {
  id?: unknown;
  aliases?: unknown;
  summary?: unknown;
  details?: unknown;
  severity?: unknown;
  database_specific?: { severity?: unknown };
  affected?: { package?: { name?: unknown; ecosystem?: unknown }; ranges?: { events?: Record<string, unknown>[] }[] }[];
}

function severityOf(v: OsvVuln): Severity {
  const ds = typeof v.database_specific?.severity === "string" ? v.database_specific.severity.trim().toUpperCase() : "";
  if (ds === "CRITICAL") return "critical";
  if (ds === "HIGH") return "high";
  if (ds === "MODERATE" || ds === "MEDIUM") return "medium";
  if (ds === "LOW") return "low";
  if (Array.isArray(v.severity)) {
    for (const s of v.severity as { type?: unknown; score?: unknown }[]) {
      if (typeof s?.score === "string") {
        const n = cvss3(s.score);
        if (n !== null) return scoreSeverity(n);
      }
    }
  }
  // Unknown is not harmless: treat it as medium so a lock set to low or medium still sees it.
  return "medium";
}

export function toFinding(v: OsvVuln, pkg: string): Finding | null {
  if (typeof v.id !== "string" || !v.id) return null;
  const fixed = new Set<string>();
  for (const a of v.affected ?? []) {
    if (a.package?.name !== pkg) continue;
    for (const r of a.ranges ?? []) for (const e of r.events ?? []) if (typeof e.fixed === "string") fixed.add(e.fixed);
  }
  const summary = typeof v.summary === "string" && v.summary ? v.summary : typeof v.details === "string" ? v.details.slice(0, 200) : "";
  return {
    id: v.id,
    aliases: Array.isArray(v.aliases) ? v.aliases.filter((a): a is string => typeof a === "string").slice(0, 10) : [],
    severity: severityOf(v),
    summary: summary.slice(0, 300),
    fixed_in: [...fixed].slice(0, 10),
    url: `https://osv.dev/vulnerability/${encodeURIComponent(v.id)}`,
  };
}

const osvDeps = (deps: Dep[]) => deps.filter((d) => d.ecosystem === "npm" && d.version !== "");
const cacheKey = (d: Dep) => `pkg:npm:${depKey(d)}`;

/** Findings per "name@version". Throws when OSV cannot be reached, so a caller keeps its last snapshot. */
export async function lookup(env: Env, deps: Dep[]): Promise<Record<string, Finding[]>> {
  const out: Record<string, Finding[]> = {};
  const ids: Record<string, string[]> = {};
  const todo: Dep[] = [];
  for (const d of osvDeps(deps)) {
    const hit = await cached<string[]>(env, cacheKey(d));
    if (hit) ids[depKey(d)] = hit;
    else todo.push(d);
  }
  for (let i = 0; i < todo.length; i += CHUNK) {
    const part = todo.slice(i, i + CHUNK);
    const res = await post(env, part);
    const results = (res as { results?: unknown } | null)?.results;
    if (!Array.isArray(results) || results.length !== part.length) throw new Error("osv bad_response");
    for (const [n, d] of part.entries()) {
      const vs = (results[n] as { vulns?: unknown } | null)?.vulns;
      if (vs !== undefined && !Array.isArray(vs)) throw new Error("osv bad_response");
      const found = (vs ?? []).map((v) => (v && typeof v === "object" ? (v as { id?: unknown }).id : undefined)).filter((x): x is string => typeof x === "string");
      ids[depKey(d)] = found;
      await store(env, cacheKey(d), found);
    }
  }
  let fetched = 0;
  const detail = new Map<string, OsvVuln>();
  for (const d of osvDeps(deps)) {
    const list: Finding[] = [];
    for (const id of ids[depKey(d)] ?? []) {
      let v = detail.get(id) ?? (await cached<OsvVuln>(env, `vuln:${id}`)) ?? undefined;
      if (!v) {
        if (++fetched > MAX_NEW_VULNS) throw new Error("osv too_many");
        v = (await readJson(await env.fetch(OSV_VULN + encodeURIComponent(id), { signal: AbortSignal.timeout(TIMEOUT_MS) }))) as OsvVuln;
        await store(env, `vuln:${id}`, v);
      }
      detail.set(id, v);
      const f = toFinding(v, d.name);
      if (f) list.push(f);
    }
    if (list.length) out[depKey(d)] = list;
  }
  return out;
}

async function post(env: Env, part: Dep[]): Promise<unknown> {
  const res = await env.fetch(OSV_BATCH, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "runtime-web" },
    body: JSON.stringify({ queries: part.map((d) => ({ package: { name: d.name, ecosystem: "npm" }, version: d.version })) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return readJson(res);
}
