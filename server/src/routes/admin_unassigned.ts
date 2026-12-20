// GET /api/admin/unassigned-services: services that sit in their owner's `default` project (created
// outside the console, e.g. by the Telegram bot), grouped by owner tenant. Instance admins only.

import type { Deps } from "../app.ts";
import { requireAdmin } from "../auth/middleware.ts";
import { dbOf } from "../auth/types.ts";
import { json } from "../http/json.ts";
import type { Router } from "../http/router.ts";
import { withRuntimeErrors } from "../runtime/errors.ts";
import { rtOf } from "../keys/keys.ts";
import type { Service, Tenant } from "../runtime/types.ts";

export interface UnassignedGroup {
  tenant_id: string;
  tenant_name: string;
  org_slug: string | null;
  services: {
    id: string;
    slug: string;
    name: string | null;
    runtime: string;
    project: string;
    environment: string;
    live_version: number | null;
  }[];
}

async function allPages<T>(page: (cursor?: string) => Promise<{ items: T[]; next_cursor?: string | null }>): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  do {
    const p = await page(cursor);
    out.push(...p.items);
    cursor = p.next_cursor ?? undefined;
  } while (cursor);
  return out;
}

export async function unassignedServices(deps: Deps): Promise<UnassignedGroup[]> {
  const op = rtOf(deps).op();
  const [tenants, services, orgs] = await Promise.all([
    allPages<Tenant>((c) => op.listTenants(c)),
    allPages<Service>((c) => op.listServices({ project: "default", ...(c ? { cursor: c } : {}) })),
    dbOf(deps).then((db) => db.all<{ tenant_id: string; slug: string }>("SELECT tenant_id, slug FROM orgs")),
  ]);
  const orgOf = new Map(orgs.map((o) => [o.tenant_id, o.slug]));
  const groups = new Map<string, UnassignedGroup>();
  for (const t of tenants) {
    groups.set(t.id, { tenant_id: t.id, tenant_name: t.name, org_slug: orgOf.get(t.id) ?? null, services: [] });
  }
  for (const s of services) {
    groups.get(s.tenant_id)?.services.push({
      id: s.id,
      slug: s.slug,
      name: s.name,
      runtime: s.runtime,
      project: s.project,
      environment: s.environment,
      live_version: s.live_version,
    });
  }
  return [...groups.values()].filter((g) => g.services.length > 0);
}

export function registerAdminUnassigned(r: Router, deps: Deps): void {
  r.get(
    "/api/admin/unassigned-services",
    requireAdmin(deps, withRuntimeErrors(async () => json({ groups: await unassignedServices(deps) }))),
  );
}
