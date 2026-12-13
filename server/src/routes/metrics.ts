// GET /api/orgs/{org}/metrics?window=5m|1h|24h&project= : live per-service request, latency and error metrics.

import type { Deps } from "../app.ts";
import { withOrgCtx } from "../apps/ctx.ts";
import { orgMetrics } from "../apps/metrics.ts";
import { json } from "../http/json.ts";
import type { Router } from "../http/router.ts";

export function registerMetrics(r: Router, deps: Deps): void {
  r.get("/api/orgs/:org/metrics", withOrgCtx(deps, async (c, ctx) =>
    json(await orgMetrics(c, ctx.url.searchParams.get("window") ?? "1h", ctx.url.searchParams.get("project") ?? "")),
  ));
}
