// Live metrics of every service the caller may read: one runtime stats call each (bounded concurrency).

import { can } from "../authz/policy.ts";
import { invalid } from "../http/errors.ts";
import { rt } from "../runtime/errors.ts";
import type * as T from "../runtime/types.ts";
import type { OrgCtx } from "./service.ts";

const WINDOWS: Record<string, { secs: number; step: "1m" | "5m" }> = { "5m": { secs: 300, step: "1m" }, "1h": { secs: 3600, step: "1m" }, "24h": { secs: 86400, step: "5m" } };
const MAX_SERVICES = 60;
const CONCURRENCY = 8;

export interface MetricPoint {
  ts: number;
  count: number;
  errors: number;
  p95_ms: number;
}
export interface ServiceMetrics {
  slug: string;
  name: string | null;
  project: string;
  environment: string;
  build_state: string;
  inflight: number;
  requests: number;
  errors: number;
  error_rate: number;
  rps: number;
  p50_ms: number;
  p95_ms: number;
  p99_ms: number;
  running: number | null;
  queued: number | null;
  limit: number | null;
  sockets: number | null;
  series: MetricPoint[];
  failed: boolean;
}
export interface MetricsView {
  window: string;
  at: number;
  step_s: number;
  services: ServiceMetrics[];
  truncated: boolean;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function row(s: T.Service, raw: unknown, secs: number): ServiceMetrics {
  const o = obj(raw);
  const total = obj(o.total);
  const adm = o.admission && typeof o.admission === "object" ? obj(o.admission) : null;
  const requests = num(o.count);
  const series = Array.isArray(o.series)
    ? o.series.map((p) => {
        const q = obj(p);
        return { ts: num(q.ts), count: num(q.count), errors: num(q.errors), p95_ms: num(q.total_p95) };
      })
    : [];
  return {
    slug: s.slug, name: s.name, project: s.project, environment: s.environment,
    build_state: s.status.build_state, inflight: s.status.inflight,
    requests, errors: num(o.errors), error_rate: num(o.error_rate), rps: requests / secs,
    p50_ms: num(total.p50_ms), p95_ms: num(total.p95_ms), p99_ms: num(total.p99_ms),
    running: adm ? num(adm.running) : null, queued: adm ? num(adm.queued) : null, limit: adm ? num(adm.limit) : null,
    sockets: o.sockets ? num(obj(o.sockets).open) : null,
    series, failed: false,
  };
}

export async function orgMetrics(c: OrgCtx, windowIn: string, project: string): Promise<MetricsView> {
  const w = WINDOWS[windowIn];
  if (!w) throw invalid({ window: "not_one_of" });
  const list: T.Service[] = [];
  const f: T.ServiceFilter = project ? { project } : {};
  let truncated = false;
  for (let i = 0; i < 50 && !truncated; i++) {
    const page = await rt(() => c.cli.listServices(f));
    for (const s of page.items) {
      if (!can(c.sub, "app.logs.read", s.project)) continue;
      if (list.length >= MAX_SERVICES) truncated = true;
      else list.push(s);
    }
    if (!page.next_cursor) break;
    f.cursor = page.next_cursor;
  }
  const out: ServiceMetrics[] = new Array<ServiceMetrics>(list.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, list.length) }, async () => {
      while (next < list.length) {
        const i = next++;
        const s = list[i] as T.Service;
        try {
          out[i] = row(s, await rt(() => c.cli.stats(s.id, windowIn, w.step)), w.secs);
        } catch {
          out[i] = { ...row(s, null, w.secs), failed: true };
        }
      }
    }),
  );
  return { window: windowIn, at: c.deps.now(), step_s: w.step === "1m" ? 60 : 300, services: out, truncated };
}
