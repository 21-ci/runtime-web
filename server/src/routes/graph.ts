// Org boards: GET /api/orgs/{org}/graph (projects, services and the call connections between them).

import type { Deps } from "../app.ts";
import { withOrgCtx } from "../apps/ctx.ts";
import { buildGraph } from "../graph/graph.ts";
import { json } from "../http/json.ts";
import type { Router } from "../http/router.ts";

export function registerGraph(r: Router, deps: Deps): void {
  r.get("/api/orgs/:org/graph", withOrgCtx(deps, async (c) => json(await buildGraph(c))));
}
