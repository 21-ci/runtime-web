// Connections between projects and services, read from what the runtime really records:
// a service's `call.allowed_callers` (slugs, svc_ ids, `env:<name>`) says who may call it.

import { can } from "../authz/policy.ts";
import { rt } from "../runtime/errors.ts";
import type * as T from "../runtime/types.ts";
import type { OrgCtx } from "../apps/service.ts";

export interface GraphService {
  id: string;
  slug: string;
  name: string | null;
  project: string;
  environment: string;
  status: string;
  live_version: number | null;
}
export interface ServiceEdge {
  /** The caller. */
  from: string;
  /** The service that lets it call. */
  to: string;
  via: "slug" | "id" | "env";
}
export interface ProjectEdge {
  from: string;
  to: string;
  count: number;
}
export interface Graph {
  projects: { slug: string; services: number }[];
  services: GraphService[];
  service_edges: ServiceEdge[];
  project_edges: ProjectEdge[];
  truncated: boolean;
}

const MAX_SERVICES = 1000;
const MAX_EDGES = 2000;

function allowedCallers(s: T.Service): string[] {
  const c = s.call;
  if (!c || typeof c !== "object") return [];
  const a = (c as { allowed_callers?: unknown }).allowed_callers;
  return Array.isArray(a) ? a.filter((x): x is string => typeof x === "string") : [];
}

export async function buildGraph(c: OrgCtx): Promise<Graph> {
  const all: T.Service[] = [];
  const f: T.ServiceFilter = {};
  let truncated = false;
  for (let i = 0; i < 50; i++) {
    const page = await rt(() => c.cli.listServices(f));
    for (const s of page.items) if (can(c.sub, "app.read", s.project)) all.push(s);
    if (all.length >= MAX_SERVICES) {
      truncated = true;
      break;
    }
    if (!page.next_cursor) break;
    f.cursor = page.next_cursor;
  }

  const bySlug = new Map(all.map((s) => [s.slug, s]));
  const byId = new Map(all.map((s) => [s.id.toLowerCase(), s]));
  const edges: ServiceEdge[] = [];
  const seen = new Set<string>();
  const add = (from: T.Service, to: T.Service, via: ServiceEdge["via"]) => {
    if (from.id === to.id || edges.length >= MAX_EDGES) {
      if (edges.length >= MAX_EDGES) truncated = true;
      return;
    }
    const k = `${from.id}>${to.id}`;
    if (seen.has(k)) return;
    seen.add(k);
    edges.push({ from: from.slug, to: to.slug, via });
  };
  for (const to of all) {
    for (const entry of allowedCallers(to)) {
      if (entry.startsWith("env:")) {
        const env = entry.slice(4);
        for (const from of all) if (from.environment === env && from.project === to.project) add(from, to, "env");
      } else {
        const from = entry.toLowerCase().startsWith("svc_") ? byId.get(entry.toLowerCase()) : bySlug.get(entry);
        if (from) add(from, to, entry.toLowerCase().startsWith("svc_") ? "id" : "slug");
      }
    }
  }

  const counts = new Map<string, number>();
  const pe = new Map<string, ProjectEdge>();
  for (const s of all) counts.set(s.project, (counts.get(s.project) ?? 0) + 1);
  for (const e of edges) {
    const a = bySlug.get(e.from)?.project;
    const b = bySlug.get(e.to)?.project;
    if (!a || !b || a === b) continue;
    const k = `${a}>${b}`;
    const cur = pe.get(k);
    if (cur) cur.count++;
    else pe.set(k, { from: a, to: b, count: 1 });
  }

  return {
    projects: [...counts].map(([slug, services]) => ({ slug, services })).sort((x, y) => x.slug.localeCompare(y.slug)),
    services: all.map((s) => ({
      id: s.id, slug: s.slug, name: s.name, project: s.project, environment: s.environment,
      status: s.status.build_state, live_version: s.live_version,
    })),
    service_edges: edges,
    project_edges: [...pe.values()],
    truncated,
  };
}
