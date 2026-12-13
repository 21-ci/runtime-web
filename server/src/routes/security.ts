// Org security overview: GET /api/orgs/{org}/security (stored scans of every readable service),
// POST /api/orgs/{org}/security/rescan {apps: [slug, …≤10]}.

import type { Deps } from "../app.ts";
import { withOrgCtx } from "../apps/ctx.ts";
import { audit } from "../audit/audit.ts";
import { invalid } from "../http/errors.ts";
import { json, readJson } from "../http/json.ts";
import type { Router } from "../http/router.ts";
import { rescanServices, securityOverview } from "../vulns/overview.ts";

export function registerSecurity(r: Router, deps: Deps): void {
  r.get("/api/orgs/:org/security", withOrgCtx(deps, async (c) => json(await securityOverview(c))));

  r.post("/api/orgs/:org/security/rescan", withOrgCtx(deps, async (c, ctx) => {
    const b = await readJson(ctx.req);
    if (!Array.isArray(b.apps) || !b.apps.every((x) => typeof x === "string")) throw invalid({ apps: "must_be_string_array" });
    const out = await rescanServices(c, b.apps as string[]);
    await audit(deps, { actor: c.actor, orgId: c.org.id, action: "vulns.scan", target: out.rows.map((r) => r.slug).join(","), detail: { bulk: true, failed: out.failed.length } });
    return json(out);
  }));
}
