// Per-App lock policy, acknowledged findings, and the lock itself: an unacknowledged finding at or above the
// policy level puts a public block on the service (rt PUT public-block); none left lifts it.

import type { Deps } from "../app.ts";
import { rethrowBudget } from "../jobs/budget.ts";
import type { Scoped } from "../runtime/client.ts";
import { AppError } from "../http/errors.ts";
import { rt } from "../runtime/errors.ts";
import type { Db } from "../storage/types.ts";
import type { Finding, Severity } from "./osv.ts";

export type Level = "low" | "medium" | "high";
export const LEVELS: readonly Level[] = ["low", "medium", "high"];
export const RANK: Record<Severity, number> = { low: 1, medium: 2, high: 3, critical: 4 };

export interface Policy {
  lock_enabled: boolean;
  level: Level;
}

export interface Ack {
  by: string | null;
  at: number;
  until: number | null;
}

const SETTING_AUTO_LOCK = "security.auto_lock_default";

export async function defaultPolicy(db: Db): Promise<Policy> {
  const row = await db.first<{ value: string }>("SELECT value FROM settings WHERE key = ?", [SETTING_AUTO_LOCK]);
  if (!row) return { lock_enabled: false, level: "high" };
  try {
    const v = JSON.parse(row.value) as { enabled?: unknown; level?: unknown };
    return { lock_enabled: v.enabled === true, level: LEVELS.includes(v.level as Level) ? (v.level as Level) : "high" };
  } catch {
    return { lock_enabled: false, level: "high" };
  }
}

export const setAutoLockStmt = (v: { enabled: boolean; level: Level }) => ({
  sql: "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  args: [SETTING_AUTO_LOCK, JSON.stringify(v)],
});

export async function getPolicy(db: Db, appId: string): Promise<Policy> {
  const r = await db.first<{ lock_enabled: number; level: string }>("SELECT lock_enabled, level FROM vuln_policy WHERE app_id = ?", [appId]);
  if (!r) return defaultPolicy(db);
  return { lock_enabled: r.lock_enabled === 1, level: LEVELS.includes(r.level as Level) ? (r.level as Level) : "high" };
}

export async function putPolicy(db: Db, orgId: string, appId: string, p: Policy): Promise<void> {
  await db.run(
    `INSERT INTO vuln_policy (app_id, org_id, lock_enabled, level) VALUES (?, ?, ?, ?)
     ON CONFLICT(app_id) DO UPDATE SET lock_enabled = excluded.lock_enabled, level = excluded.level`,
    [appId, orgId, p.lock_enabled ? 1 : 0, p.level],
  );
}

/** Active acknowledgements by OSV id (an expired `until` no longer counts). */
export async function activeAcks(db: Db, appId: string, now: number): Promise<Map<string, Ack>> {
  const rows = await db.all<{ osv_id: string; by_user: string | null; at: number; until: number | null }>(
    "SELECT osv_id, by_user, at, until FROM vuln_acks WHERE app_id = ?",
    [appId],
  );
  const out = new Map<string, Ack>();
  for (const r of rows) if (r.until === null || r.until > now) out.set(r.osv_id, { by: r.by_user, at: r.at, until: r.until });
  return out;
}

export async function setAck(db: Db, orgId: string, appId: string, osvId: string, by: string | null, at: number, until: number | null): Promise<void> {
  await db.run(
    `INSERT INTO vuln_acks (app_id, osv_id, org_id, by_user, at, until) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(app_id, osv_id) DO UPDATE SET by_user = excluded.by_user, at = excluded.at, until = excluded.until`,
    [appId, osvId, orgId, by, at, until],
  );
}

export async function clearAck(db: Db, appId: string, osvId: string): Promise<void> {
  await db.run("DELETE FROM vuln_acks WHERE app_id = ? AND osv_id = ?", [appId, osvId]);
}

export interface Block {
  reason: string;
  level: Level;
}

/** The block the snapshot calls for, or null. */
export function wantedBlock(policy: Policy, findings: Finding[], acks: Map<string, Ack>): Block | null {
  if (!policy.lock_enabled) return null;
  const floor = RANK[policy.level];
  const open = new Map<string, Finding>();
  for (const f of findings) if (RANK[f.severity] >= floor && !acks.has(f.id)) open.set(f.id, f);
  if (!open.size) return null;
  const top = Math.max(...[...open.values()].map((f) => RANK[f.severity]));
  const ids = [...open.keys()].sort();
  const shown = ids.slice(0, 5).join(", ") + (ids.length > 5 ? ` and ${ids.length - 5} more` : "");
  return { level: top >= RANK.high ? "high" : top >= RANK.medium ? "medium" : "low", reason: `Unacknowledged vulnerabilities: ${shown}` };
}

interface LockRow extends Record<string, unknown> {
  locked_reason: string | null;
  locked_level: string | null;
  locked_since: number | null;
}

export async function lockState(db: Db, appId: string): Promise<{ reason: string; level: Level; since: number } | null> {
  const r = await db.first<LockRow>("SELECT locked_reason, locked_level, locked_since FROM vuln_policy WHERE app_id = ?", [appId]);
  if (!r || r.locked_reason === null || r.locked_since === null) return null;
  return { reason: r.locked_reason, level: r.locked_level as Level, since: r.locked_since };
}

/**
 * Brings the service's public block in line with the wanted one. Writes only on change, and records what it
 * set so a later evaluation can lift it even after the policy was switched off. Returns whether it is blocked.
 */
export async function applyBlock(deps: Pick<Deps, "storage" | "now">, orgId: string, cli: Scoped, serviceId: string, appId: string, policy: Policy, want: Block | null): Promise<boolean> {
  const db = deps.storage.db;
  const cur = await lockState(db, appId);
  if (want) {
    if (cur && cur.reason === want.reason && cur.level === want.level) return true;
    const since = cur?.since ?? deps.now();
    await rt(() => cli.putPublicBlock(serviceId, { reason: want.reason, level: want.level, since }));
    await db.run(
      `INSERT INTO vuln_policy (app_id, org_id, lock_enabled, level, locked_reason, locked_level, locked_since) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(app_id) DO UPDATE SET locked_reason = excluded.locked_reason, locked_level = excluded.locked_level, locked_since = excluded.locked_since`,
      [appId, orgId, policy.lock_enabled ? 1 : 0, policy.level, want.reason, want.level, since],
    );
    return true;
  }
  if (!cur) return false;
  try {
    await rt(() => cli.deletePublicBlock(serviceId));
  } catch (e) {
    rethrowBudget(e);
    if (!(e instanceof AppError && e.status === 404)) throw e;
  }
  await db.run("UPDATE vuln_policy SET locked_reason = NULL, locked_level = NULL, locked_since = NULL WHERE app_id = ?", [appId]);
  return false;
}
