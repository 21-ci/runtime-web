// Notices: a new release of Runtime Web or the runtime, and published GitHub security advisories of those two
// repositories that affect the running version. The list is rebuilt by the update job and on "check now";
// reading it never touches the network. Dismissing is per user.

import type { Deps } from "../app.ts";
import { readCapped } from "../git/provider.ts";
import { BudgetExhausted } from "../jobs/budget.ts";
import type { Db, Stmt } from "../storage/types.ts";
import { compareVersions } from "../updates/version.ts";

const SETTING_VULN_SCAN = "security.vuln_scan_enabled";
const UPSERT = "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value";
const MAX_BODY_BYTES = 4_000_000;
const MAX_ADVISORIES = 50;
const SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** Scanning (advisory notices, dependency scan) is on unless an admin switched it off. */
export async function vulnScanEnabled(db: Db): Promise<boolean> {
  const row = await db.first<{ value: string }>("SELECT value FROM settings WHERE key = ?", [SETTING_VULN_SCAN]);
  return row?.value !== "false";
}

export const setVulnScanStmt = (enabled: boolean): Stmt => ({ sql: UPSERT, args: [SETTING_VULN_SCAN, String(enabled)] });

export interface Notice {
  id: string;
  kind: "update" | "advisory";
  severity: Severity;
  title: string;
  body: string;
  url: string;
  created_at: number;
}

export interface NoticeTarget {
  /** Short id part: "rtweb" or "rt". */
  key: string;
  repo: string;
  /** Running version; null/"dev" when unknown. */
  current: string | null;
}
export interface ReleaseTarget extends NoticeTarget {
  version: string;
  tag: string;
}
export interface NoticeInput {
  /** Releases newer than the running version (empty when the update check is off). */
  releases: ReleaseTarget[];
  /** Repositories whose advisories are checked (only when scanning is on). */
  advisoryTargets: NoticeTarget[];
  /** False keeps the stored advisory notices as they are (no network). */
  fetchAdvisories: boolean;
}

const clip = (s: unknown, max: number) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, max) : "");

/**
 * Whether `version` is inside a GitHub advisory range such as ">= 1.0.0, < 1.2.3". null when the range or the
 * version cannot be parsed: an unreadable range never raises an alarm.
 */
export function rangeAffects(version: string, range: string): boolean | null {
  const parts = range.split(",").map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  for (const p of parts) {
    const m = /^(<=|>=|<|>|=)?\s*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.exec(p);
    if (!m) return null;
    const c = compareVersions(version, m[2] as string);
    if (c === null) return null;
    const op = m[1] ?? "=";
    const ok = op === "<" ? c < 0 : op === "<=" ? c <= 0 : op === ">" ? c > 0 : op === ">=" ? c >= 0 : c === 0;
    if (!ok) return false;
  }
  return true;
}

interface RawAdvisory {
  ghsa_id?: unknown;
  summary?: unknown;
  description?: unknown;
  severity?: unknown;
  html_url?: unknown;
  state?: unknown;
  published_at?: unknown;
  vulnerabilities?: unknown;
}

/** Published advisories of a repository; null when the fetch failed (the caller keeps what it had). */
async function fetchAdvisories(f: typeof fetch, repo: string): Promise<RawAdvisory[] | null> {
  try {
    const res = await f(`https://api.github.com/repos/${repo}/security-advisories?state=published&per_page=${MAX_ADVISORIES}`, {
      headers: { accept: "application/vnd.github+json", "user-agent": "runtime-web", "x-github-api-version": "2022-11-28" },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok || !res.body) return null;
    const raw = await readCapped(res.body, MAX_BODY_BYTES);
    const list = raw ? (JSON.parse(new TextDecoder().decode(raw)) as unknown) : null;
    return Array.isArray(list) ? (list as RawAdvisory[]) : null;
  } catch (e) {
    if (e instanceof BudgetExhausted) throw e;
    return null;
  }
}

const GHSA = /^GHSA(-[0-9a-z]{4}){3}$/;

function advisoryNotice(t: NoticeTarget, a: RawAdvisory, now: number): Notice | null {
  if (a.state !== undefined && a.state !== "published") return null;
  const ghsa = typeof a.ghsa_id === "string" ? a.ghsa_id : "";
  if (!GHSA.test(ghsa) || !t.current || !Array.isArray(a.vulnerabilities)) return null;
  const hit = (a.vulnerabilities as { vulnerable_version_range?: unknown; patched_versions?: unknown }[]).find(
    (v) => typeof v?.vulnerable_version_range === "string" && rangeAffects(t.current as string, v.vulnerable_version_range) === true,
  );
  if (!hit) return null;
  const severity = SEVERITIES.find((s) => s === a.severity) ?? "medium";
  const patched = clip(hit.patched_versions, 80);
  const published = typeof a.published_at === "string" ? Date.parse(a.published_at) : NaN;
  return {
    id: `advisory-${t.key}-${ghsa.toLowerCase()}`,
    kind: "advisory",
    severity,
    title: clip(a.summary, 200) || `Security advisory ${ghsa}`,
    body: [clip(a.description, 500), patched ? `Fixed in ${patched}.` : ""].filter(Boolean).join(" "),
    // Always the advisory page of the repository, whatever the response claims.
    url: `https://github.com/${t.repo}/security/advisories/${ghsa}`,
    created_at: Number.isFinite(published) ? published : now,
  };
}

/** Rebuilds the notice rows. A repository whose advisory fetch failed keeps its previous advisory notices. */
export async function refreshNotices(deps: Deps, f: typeof fetch, input: NoticeInput): Promise<void> {
  const db = deps.storage.db;
  const now = deps.now();
  const scan = await vulnScanEnabled(db);
  const next: Notice[] = input.releases.map((r) => ({
    id: `update-${r.key}-${r.version}`,
    kind: "update",
    severity: "low",
    title: `${r.key === "rtweb" ? "Runtime Web" : "Runtime"} ${r.version} is available`,
    body: `Running ${r.current ?? "unknown"}.`,
    url: `https://github.com/${r.repo}/releases/tag/${r.tag}`,
    created_at: now,
  }));
  const keepPrefixes: string[] = [];
  if (scan && !input.fetchAdvisories) keepPrefixes.push("advisory-");
  if (scan && input.fetchAdvisories) {
    for (const t of input.advisoryTargets) {
      const list = await fetchAdvisories(f, t.repo);
      if (list === null) {
        keepPrefixes.push(`advisory-${t.key}-`);
        continue;
      }
      for (const a of list.slice(0, MAX_ADVISORIES)) {
        const n = advisoryNotice(t, a, now);
        if (n) next.push(n);
      }
    }
  }
  const existing = await db.all<{ id: string; created_at: number }>("SELECT id, created_at FROM notices");
  const keep = new Map(existing.map((e) => [e.id, e.created_at]));
  const wanted = new Set(next.map((n) => n.id));
  const stmts: Stmt[] = [];
  for (const e of existing) {
    if (wanted.has(e.id) || keepPrefixes.some((p) => e.id.startsWith(p))) continue;
    stmts.push({ sql: "DELETE FROM notices WHERE id = ?", args: [e.id] }, { sql: "DELETE FROM notice_dismissals WHERE notice_id = ?", args: [e.id] });
  }
  for (const n of next) {
    stmts.push({
      sql: `INSERT INTO notices (id, kind, severity, title, body, url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET severity = excluded.severity, title = excluded.title, body = excluded.body, url = excluded.url`,
      args: [n.id, n.kind, n.severity, n.title, n.body, n.url, keep.get(n.id) ?? n.created_at],
    });
  }
  if (stmts.length) await db.batch(stmts);
}

export async function listNotices(db: Db, userId: string): Promise<Notice[]> {
  return db.all<Notice & Record<string, unknown>>(
    `SELECT id, kind, severity, title, body, url, created_at FROM notices n
     WHERE NOT EXISTS (SELECT 1 FROM notice_dismissals d WHERE d.notice_id = n.id AND d.user_id = ?)
     ORDER BY created_at DESC, id`,
    [userId],
  ) as Promise<Notice[]>;
}

/** Dismisses for one user; false when the notice does not exist. Dismissing twice is fine. */
export async function dismissNotice(db: Db, userId: string, id: string, now: number): Promise<boolean> {
  if (!(await db.first("SELECT 1 AS x FROM notices WHERE id = ?", [id]))) return false;
  await db.run("INSERT OR IGNORE INTO notice_dismissals (notice_id, user_id, dismissed_at) VALUES (?, ?, ?)", [id, userId, now]);
  return true;
}
