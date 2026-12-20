// Org agent (org admins only): settings, chat turns, the runs and events a turn leaves behind, the change an
// action would make, and approval of the actions it proposes.

import type { Deps } from "../app.ts";
import { diffOf, ctxFor, decide } from "../agent/actions.ts";
import { chat } from "../agent/chat.ts";
import { getConfig, putConfig } from "../agent/config.ts";
import { eventsResponse, getRun, listRuns } from "../agent/runs.ts";
import { audit } from "../audit/audit.ts";
import { authOf, requireSession, withRetryAfter } from "../auth/middleware.ts";
import { json, readJson } from "../http/json.ts";
import type { Handler, RequestContext, Router } from "../http/router.ts";
import { orgAccess } from "../orgs/members.ts";
import type * as A from "../apps/service.ts";

export function registerAgent(router: Router, deps: Deps): void {
  const route = (h: (c: A.OrgCtx, ctx: RequestContext) => Promise<Response>): Handler =>
    withRetryAfter(requireSession(deps, async (ctx) => h(await ctxFor(deps, authOf(ctx).user, ctx.params.org ?? ""), ctx)));
  const base = "/api/orgs/:org/agent";

  router.get(`${base}/config`, withRetryAfter(requireSession(deps, async (ctx) => {
    const { org } = await orgAccess(deps, authOf(ctx).user, ctx.params.org ?? "", "org.update");
    return json(await getConfig(deps, org.id));
  })));

  router.put(`${base}/config`, withRetryAfter(requireSession(deps, async (ctx) => {
    const { org, actor } = await orgAccess(deps, authOf(ctx).user, ctx.params.org ?? "", "org.update");
    const b = await readJson(ctx.req);
    const out = await putConfig(deps, org.id, b);
    await audit(deps, { actor, orgId: org.id, action: "agent.config", target: "", detail: { base_url: out.base_url, model: out.model, approval_mode: out.approval_mode, key_changed: b.api_key !== undefined } });
    return json(out);
  })));

  router.post(`${base}/chat`, route(async (c, ctx) => json(await chat(c, await readJson(ctx.req)))));

  // Runs, their events and an action's change are read under the same rule as the chat that made them.
  router.get(`${base}/runs`, route(async (c, ctx) => json(await listRuns(c, ctx.url.searchParams))));
  router.get(`${base}/runs/:id`, route(async (c, ctx) => json(await getRun(c, ctx.params.id ?? ""))));
  router.get(`${base}/runs/:id/events`, route(async (c, ctx) => eventsResponse(c, ctx.params.id ?? "", ctx.url.searchParams)));
  router.get(`${base}/actions/:id/diff`, route(async (c, ctx) => json(await diffOf(c, ctx.params.id ?? ""))));

  router.post(`${base}/actions/:id/approve`, route(async (c, ctx) => json(await decide(c, ctx.params.id ?? "", true))));
  router.post(`${base}/actions/:id/reject`, route(async (c, ctx) => json(await decide(c, ctx.params.id ?? "", false))));
}
