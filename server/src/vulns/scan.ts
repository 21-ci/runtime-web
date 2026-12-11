// Component scan of an App's live version and the lock evaluation that follows it.

import type { Deps } from "../app.ts";
import { rethrowBudget } from "../jobs/budget.ts";
import type { Job, JobCtx } from "../jobs/runner.ts";
import { dbOf } from "../auth/types.ts";
import { getOrg, type Org } from "../orgs/orgs.ts";
import type { Scoped } from "../runtime/client.ts";
import { rt } from "../runtime/errors.ts";
import { orgClient } from "../apps/service.ts";
import { vulnScanEnabled } from "../notices/notices.ts";
import { notify } from "../notify/telegram.ts";
import { depKey, fetchDeps, type Dep } from "./deps.ts";
import { lookup, type Finding } from "./osv.ts";
import { activeAcks, applyBlock, getPolicy, lockState, wantedBlock, type Ack, type Policy } from "./policy.ts";

const SIX_HOURS_MS = 6 * 3_600_000;
/** Apps scanned per job run; a run that stops early is due again on the next tick. */
const SWEEP_APPS = 10;

type Findings = Record<string, Finding[]>;

interface Snapshot {
  version: number;
  scanned_at: number;
  deps: Dep[];
  findings: Findings;
}

export interface Target {
  org: Org;
  cli: Scoped;
  /** Runtime service id. */
  serviceId: string;
  /** Stable key for this App's rows (the service id). */
  appId: string;
  slug: string;
}

type Env = Pick<Deps, "storage" | "now" | "fetch">;

async function readSnapshot(deps: Env, appId: string): Promise<Snapshot | null> {
  const r = await deps.storage.db.first<{ version: number; scanned_at: number; deps: string; findings: string }>(
    "SELECT version, scanned_at, deps, findings FROM app_deps WHERE app_id = ?",
    [appId],
  );
  return r ? { version: r.version, scanned_at: r.scanned_at, deps: JSON.parse(r.deps) as Dep[], findings: JSON.parse(r.findings) as Findings } : null;
}

const flat = (s: Snapshot | null): Finding[] => (s ? Object.values(s.findings).flat() : []);

/** Re-evaluates the lock from the stored snapshot, acks and policy. Scan switched off: nothing blocks. */
export async function evaluateLock(deps: Deps | Env, t: Target): Promise<{ blocked: boolean; policy: Policy }> {
  const db = deps.storage.db;
  const policy = await getPolicy(db, t.appId);
  const scanning = await vulnScanEnabled(db);
  const want = scanning ? wantedBlock(policy, flat(await readSnapshot(deps, t.appId)), await activeAcks(db, t.appId, deps.now())) : null;
  const before = await lockState(db, t.appId);
  const blocked = await applyBlock(deps, t.org.id, t.cli, t.serviceId, t.appId, policy, want);
  if ("config" in deps) {
    const after = blocked ? await lockState(db, t.appId) : null;
    if (after && after.since !== before?.since) {
      await notify(deps, { event: "security", key: `lock:${t.appId}:${after.since}`, text: `🔒 ${t.org.slug}/${t.slug} is locked (${after.level}). ${after.reason}` });
    } else if (!blocked && before) {
      await notify(deps, { event: "security", key: `unlock:${t.appId}:${before.since}`, text: `🔓 ${t.org.slug}/${t.slug} is unlocked.` });
    }
  }
  return { blocked, policy };
}

/** Fetches the dependency list and OSV answers for the live version, stores them and evaluates the lock. */
export async function scanApp(deps: Deps | Env, t: Target, liveVersion: number | null): Promise<Snapshot | null> {
  const db = deps.storage.db;
  if (liveVersion === null || !(await vulnScanEnabled(db))) {
    await evaluateLock(deps, t);
    return readSnapshot(deps, t.appId);
  }
  const list = await fetchDeps(t.cli, t.serviceId, liveVersion);
  const findings = await lookup({ db, now: deps.now, fetch: deps.fetch ?? globalThis.fetch }, list);
  const snap: Snapshot = { version: liveVersion, scanned_at: deps.now(), deps: list, findings };
  const known = new Set(flat(await readSnapshot(deps, t.appId)).map((f) => f.id));
  await db.run(
    `INSERT INTO app_deps (app_id, org_id, version, scanned_at, deps, findings) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(app_id) DO UPDATE SET org_id = excluded.org_id, version = excluded.version, scanned_at = excluded.scanned_at, deps = excluded.deps, findings = excluded.findings`,
    [t.appId, t.org.id, snap.version, snap.scanned_at, JSON.stringify(list), JSON.stringify(findings)],
  );
  const fresh = flat(snap).filter((f) => (f.severity === "high" || f.severity === "critical") && !known.has(f.id));
  if (fresh.length && "config" in deps) {
    const ids = [...new Set(fresh.map((f) => f.id))].sort();
    const shown = ids.slice(0, 5).join(", ") + (ids.length > 5 ? ` and ${ids.length - 5} more` : "");
    await notify(deps, { event: "security", key: `vuln:${t.appId}:${ids.join(",")}`, text: `⚠️ ${t.org.slug}/${t.slug}: new high or critical vulnerabilities: ${shown}`, dedupeSeconds: 7 * 86400 });
  }
  await evaluateLock(deps, t);
  return snap;
}

export async function liveVersionOf(t: Target): Promise<number | null> {
  return (await rt(() => t.cli.getService(t.serviceId))).value.live_version;
}

export interface DepsView {
  scanned_at: number | null;
  items: (Dep & { findings: (Omit<Finding, "severity"> & { severity: Finding["severity"]; acknowledged: Ack | null })[] })[];
  policy: Policy;
  scan_enabled: boolean;
  blocked: { reason: string; level: string; since: number } | null;
}

/** The stored snapshot (scanned only when `rescan`; reads never mutate), joined with acks. */
export async function view(deps: Deps | Env, t: Target, rescan: boolean): Promise<DepsView> {
  const db = deps.storage.db;
  let snap = await readSnapshot(deps, t.appId);
  const enabled = await vulnScanEnabled(db);
  if (rescan) {
    if (enabled) snap = await scanApp(deps, t, await liveVersionOf(t));
    else await evaluateLock(deps, t);
  }
  const acks = await activeAcks(db, t.appId, deps.now());
  const items = (snap?.deps ?? []).map((d) => ({
    ...d,
    findings: (snap?.findings[depKey(d)] ?? []).map((f) => ({ ...f, acknowledged: acks.get(f.id) ?? null })),
  }));
  return { scanned_at: snap?.scanned_at ?? null, items, policy: await getPolicy(db, t.appId), scan_enabled: enabled, blocked: await lockState(db, t.appId) };
}

export async function hasFinding(deps: Env, appId: string, osvId: string): Promise<boolean> {
  return flat(await readSnapshot(deps, appId)).some((f) => f.id === osvId);
}

// ---- periodic scan ----

async function sweepOrg(deps: Deps, org: Org, budget: { left: number }): Promise<void> {
  const cli = await orgClient(deps, org);
  const now = deps.now();
  const scanning = await vulnScanEnabled(deps.storage.db);
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const p = await rt(() => cli.listServices(cursor ? { cursor } : {}));
    for (const s of p.items) {
      if (s.live_version === null) continue;
      const t: Target = { org, cli, serviceId: s.id, appId: s.id, slug: s.slug };
      const snap = await readSnapshot(deps, s.id);
      const due = scanning && (!snap || snap.version !== s.live_version || now - snap.scanned_at >= SIX_HOURS_MS);
      try {
        if (due) {
          if (budget.left <= 0) return;
          budget.left--;
          await scanApp(deps, t, s.live_version);
        } else if ((scanning && (await getPolicy(deps.storage.db, s.id)).lock_enabled) || (await lockState(deps.storage.db, s.id))) {
          // Acks expire and policy defaults change between scans.
          await evaluateLock(deps, t);
        }
      } catch (e) {
        rethrowBudget(e);
        console.error("vuln scan failed:", s.slug, (e as Error).message);
      }
    }
    if (!p.next_cursor) return;
    cursor = p.next_cursor;
  }
}

export async function sweep(deps: Deps, cursor: string | null): Promise<{ cursor: string } | undefined> {
  const db = await dbOf(deps);
  if (!deps.rtctl) return undefined;
  const orgs = await db.all<{ id: string }>("SELECT id FROM orgs WHERE deleted_at IS NULL AND id > ? ORDER BY id LIMIT 50", [cursor ?? ""]);
  const budget = { left: SWEEP_APPS };
  for (const o of orgs) {
    if (budget.left <= 0) return { cursor: cursor ?? "" };
    const org = await getOrg(db, o.id);
    if (!org) continue;
    try {
      await sweepOrg(deps, org, budget);
    } catch (e) {
      rethrowBudget(e);
      console.error("vuln sweep failed:", org.slug, (e as Error).message);
    }
    // An org cut short by the app budget is retried from its start next run.
    if (budget.left <= 0) return { cursor: cursor ?? "" };
    cursor = o.id;
  }
  return orgs.length === 50 && cursor ? { cursor } : undefined;
}

export const VULN_SCAN_JOB: Job = {
  name: "vuln_scan",
  everyMs: SIX_HOURS_MS,
  run: ({ deps, cursor }: JobCtx) => sweep(deps as Deps, cursor),
};
