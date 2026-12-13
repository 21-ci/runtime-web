// Session + org access resolved into the OrgCtx the app services take.

import type { Deps } from "../app.ts";
import { authOf, requireSession } from "../auth/middleware.ts";
import type { Action } from "../authz/policy.ts";
import type { Handler, RequestContext } from "../http/router.ts";
import { orgAccess } from "../orgs/members.ts";
import { orgClient, type OrgCtx } from "./service.ts";

/** Runs h with the caller's OrgCtx. `action` is checked at org level (no project); per-project checks stay with h. */
export function withOrgCtx(deps: Deps, h: (c: OrgCtx, ctx: RequestContext) => Promise<Response>, action?: Action): Handler {
  return requireSession(deps, async (ctx) => {
    const { user } = authOf(ctx);
    const { org, subject, actor } = await orgAccess(deps, user, ctx.params.org ?? "", action);
    return h({ deps, org, sub: subject, actor, cli: await orgClient(deps, org) }, ctx);
  });
}
