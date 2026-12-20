// Component scan of an App: dependencies with OSV findings, acknowledgements, and the lock policy.

import type { Deps } from "../app.ts";
import * as A from "../apps/service.ts";
import { audit } from "../audit/audit.ts";
import { authOf, requireSession, withRetryAfter } from "../auth/middleware.ts";
import { invalid, notFound } from "../http/errors.ts";
import { json, noContent, readJson } from "../http/json.ts";
import type { Handler, RequestContext, Router } from "../http/router.ts";
import { orgAccess } from "../orgs/members.ts";
import type { Action } from "../authz/policy.ts";
import { evaluateLock, hasFinding, view, type Target } from "../vulns/scan.ts";
import { clearAck, getPolicy, LEVELS, putPolicy, setAck, type Level } from "../vulns/policy.ts";

type H = (c: A.OrgCtx, t: Target, ctx: RequestContext) => Promise<Response>;

export function registerVulns(router: Router, deps: Deps): void {
  const route = (action: Action, h: H): Handler =>
    withRetryAfter(
      requireSession(deps, async (ctx) => {
        const { user } = authOf(ctx);
        const { org, subject, actor } = await orgAccess(deps, user, ctx.params.org ?? "");
        const c: A.OrgCtx = { deps, org, sub: subject, actor, cli: await A.orgClient(deps, org) };
        const app = await A.appFor(c, ctx.params.app ?? "", action);
        if (app.project !== (ctx.params.project ?? "")) throw notFound();
        return h(c, { org, cli: c.cli, serviceId: app.id, appId: app.id, slug: app.slug }, ctx);
      }),
    );
  const base = "/api/orgs/:org/projects/:project/apps/:app";
  const record = (c: A.OrgCtx, action: string, t: Target, detail: unknown) =>
    audit(deps, { actor: c.actor, orgId: c.org.id, action, target: t.slug, detail });

  router.get(`${base}/dependencies`, route("app.read", async (_c, t) => json(await view(deps, t, false))));

  router.post(`${base}/dependencies/scan`, route("app.update", async (c, t) => {
    const out = await view(deps, t, true);
    await record(c, "vulns.scan", t, { findings: out.items.reduce((n, d) => n + d.findings.length, 0) });
    return json(out);
  }));

  router.post(`${base}/vulns/:osv_id/ack`, route("app.update", async (c, t, ctx) => {
    const osv = ctx.params.osv_id ?? "";
    const b = await readJson(ctx.req).catch(() => ({}) as Record<string, unknown>);
    let until: number | null = null;
    if (b.until !== undefined && b.until !== null) {
      until = typeof b.until === "number" ? b.until : typeof b.until === "string" ? Date.parse(b.until) : NaN;
      if (!Number.isFinite(until) || until <= deps.now() || until > deps.now() + 365 * 86_400_000) throw invalid({ until: "must_be_future" });
    }
    if (!(await hasFinding(deps, t.appId, osv))) throw notFound();
    await setAck(deps.storage.db, c.org.id, t.appId, osv, c.actor.userId ?? null, deps.now(), until);
    await record(c, "vulns.ack", t, { osv_id: osv, until });
    await evaluateLock(deps, t);
    return json(await view(deps, t, false));
  }));

  router.delete(`${base}/vulns/:osv_id/ack`, route("app.update", async (c, t, ctx) => {
    const osv = ctx.params.osv_id ?? "";
    await clearAck(deps.storage.db, t.appId, osv);
    await record(c, "vulns.unack", t, { osv_id: osv });
    await evaluateLock(deps, t);
    return noContent();
  }));

  router.get(`${base}/vuln-policy`, route("app.read", async (_c, t) => json(await getPolicy(deps.storage.db, t.appId))));

  router.put(`${base}/vuln-policy`, route("app.update", async (c, t, ctx) => {
    const b = await readJson(ctx.req);
    const fields: Record<string, string> = {};
    if (typeof b.lock_enabled !== "boolean") fields.lock_enabled = "must_be_boolean";
    if (!LEVELS.includes(b.level as Level)) fields.level = "invalid";
    if (Object.keys(fields).length) throw invalid(fields);
    await putPolicy(deps.storage.db, c.org.id, t.appId, { lock_enabled: b.lock_enabled as boolean, level: b.level as Level });
    await record(c, "vulns.policy", t, { lock_enabled: b.lock_enabled, level: b.level });
    await evaluateLock(deps, t);
    return json(await getPolicy(deps.storage.db, t.appId));
  }));
}
