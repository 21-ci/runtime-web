// Org-wide scan overview: one row per service from its stored scan (reads never scan), and a bounded bulk rescan.

import { can } from "../authz/policy.ts";
import { invalid } from "../http/errors.ts";
import { rt } from "../runtime/errors.ts";
import type * as T from "../runtime/types.ts";
import type { OrgCtx } from "../apps/service.ts";
import type { Severity } from "./osv.ts";
import { view, type Target } from "./scan.ts";

const MAX_SERVICES = 200;
export const MAX_RESCAN = 10;
const SEVERITIES: readonly Severity[] = ["critical", "high", "medium", "low"];

export interface SecurityRow {
  slug: string;
  name: string | null;
  project: string;
  environment: string;
  live_version: number | null;
  scanned_at: number | null;
  dependencies: number;
  /** Findings not acknowledged, by severity. */
  counts: Record<Severity, number>;
  acknowledged: number;
  lock_enabled: boolean;
  blocked: { reason: string; level: string; since: number } | null;
}
export interface SecurityView {
  scan_enabled: boolean;
  services: SecurityRow[];
  totals: Record<Severity, number>;
  truncated: boolean;
}

const zero = (): Record<Severity, number> => ({ critical: 0, high: 0, medium: 0, low: 0 });

async function rowOf(c: OrgCtx, s: T.Service, rescan: boolean): Promise<{ row: SecurityRow; enabled: boolean }> {
  const t: Target = { org: c.org, cli: c.cli, serviceId: s.id, appId: s.id, slug: s.slug };
  const v = await view(c.deps, t, rescan);
  const counts = zero();
  let acknowledged = 0;
  for (const d of v.items) {
    for (const f of d.findings) {
      if (f.acknowledged) acknowledged++;
      else counts[f.severity]++;
    }
  }
  return {
    enabled: v.scan_enabled,
    row: {
      slug: s.slug, name: s.name, project: s.project, environment: s.environment, live_version: s.live_version,
      scanned_at: v.scanned_at, dependencies: v.items.length, counts, acknowledged,
      lock_enabled: v.policy.lock_enabled, blocked: v.blocked,
    },
  };
}

async function visible(c: OrgCtx, want: (s: T.Service) => boolean): Promise<{ list: T.Service[]; truncated: boolean }> {
  const list: T.Service[] = [];
  const f: T.ServiceFilter = {};
  let truncated = false;
  for (let i = 0; i < 50 && !truncated; i++) {
    const page = await rt(() => c.cli.listServices(f));
    for (const s of page.items) {
      if (!can(c.sub, "app.read", s.project) || !want(s)) continue;
      if (list.length >= MAX_SERVICES) truncated = true;
      else list.push(s);
    }
    if (!page.next_cursor) break;
    f.cursor = page.next_cursor;
  }
  return { list, truncated };
}

function summarize(rows: SecurityRow[], enabled: boolean, truncated: boolean): SecurityView {
  const totals = zero();
  for (const r of rows) for (const k of SEVERITIES) totals[k] += r.counts[k];
  rows.sort((a, b) => SEVERITIES.reduce((d, k) => d || b.counts[k] - a.counts[k], 0) || a.slug.localeCompare(b.slug));
  return { scan_enabled: enabled, services: rows, totals, truncated };
}

export async function securityOverview(c: OrgCtx): Promise<SecurityView> {
  const { list, truncated } = await visible(c, () => true);
  const rows: SecurityRow[] = [];
  let enabled = false;
  for (const s of list) {
    const r = await rowOf(c, s, false);
    enabled = r.enabled;
    rows.push(r.row);
  }
  return summarize(rows, enabled, truncated);
}

/** Rescans the named services (at most MAX_RESCAN, each needs app.update on its project) and returns their fresh rows. */
export async function rescanServices(c: OrgCtx, slugs: string[]): Promise<{ rows: SecurityRow[]; failed: string[] }> {
  const uniq = [...new Set(slugs)];
  if (uniq.length === 0 || uniq.length > MAX_RESCAN) throw invalid({ apps: "count_out_of_range" });
  const { list } = await visible(c, (s) => uniq.includes(s.slug));
  const rows: SecurityRow[] = [];
  const failed: string[] = [];
  for (const s of list) {
    if (!can(c.sub, "app.update", s.project)) {
      failed.push(s.slug);
      continue;
    }
    try {
      rows.push((await rowOf(c, s, true)).row);
    } catch {
      failed.push(s.slug);
    }
  }
  for (const u of uniq) if (!list.some((s) => s.slug === u)) failed.push(u);
  return { rows, failed };
}
