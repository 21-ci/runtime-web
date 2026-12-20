// The GitHub App: instance admins configure it; org members use its installations to pick a repository.

import { importRs256Key } from "../crypto/rsa.ts";
import type { Deps } from "../app.ts";
import { audit, auditStmt } from "../audit/audit.ts";
import { authOf, requireAdmin, requireSession, withRetryAfter } from "../auth/middleware.ts";
import { dbOf } from "../auth/types.ts";
import { completeConnect, getGithubApp, listInstallationRepos, listInstallations, putGithubApp, startConnect } from "../git/github_app.ts";
import { invalid } from "../http/errors.ts";
import { json, readJson } from "../http/json.ts";
import type { Router } from "../http/router.ts";
import { orgAccess } from "../orgs/members.ts";
import { AppError } from "../http/errors.ts";

const APP_ID_RE = /^[0-9]{1,20}$/;
const SLUG_RE = /^[A-Za-z0-9-]{1,100}$/;
const PEM_RE = /^-----BEGIN (?:RSA )?PRIVATE KEY-----[\s\S]{1,8000}-----END (?:RSA )?PRIVATE KEY-----\s*$/;
const validKey = async (pem: string): Promise<boolean> => {
  try {
    await importRs256Key(pem);
    return true;
  } catch {
    return false;
  }
};
const INSTALL_RE = /^[0-9]{1,20}$/;

export function registerGithubApp(r: Router, deps: Deps): void {
  r.get("/api/admin/github-app", requireAdmin(deps, withRetryAfter(async () => json(await getGithubApp(deps)))));

  r.put(
    "/api/admin/github-app",
    requireAdmin(
      deps,
      withRetryAfter(async (ctx) => {
        const b = await readJson<Record<string, unknown>>(ctx.req);
        const cur = await getGithubApp(deps);
        const fields: Record<string, string> = {};
        const appId = b.app_id === undefined ? cur.app_id : String(b.app_id);
        const slug = b.slug === undefined ? cur.slug : b.slug;
        if (!APP_ID_RE.test(appId)) fields.app_id = "pattern";
        if (typeof slug !== "string" || !SLUG_RE.test(slug)) fields.slug = "pattern";
        if (b.private_key !== undefined && (typeof b.private_key !== "string" || !PEM_RE.test(b.private_key) || !(await validKey(b.private_key)))) fields.private_key = "pattern";
        if (b.webhook_secret !== undefined && (typeof b.webhook_secret !== "string" || b.webhook_secret.length < 1 || b.webhook_secret.length > 256)) fields.webhook_secret = "pattern"; // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret -- a field name or encryption context label, not a secret
        if (b.client_id !== undefined && (typeof b.client_id !== "string" || !/^[A-Za-z0-9._-]{1,100}$/.test(b.client_id))) fields.client_id = "pattern";
        if (b.client_secret !== undefined && (typeof b.client_secret !== "string" || b.client_secret.length < 1 || b.client_secret.length > 256)) fields.client_secret = "pattern"; // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret -- a field name or encryption context label, not a secret
        if (Object.keys(fields).length) throw invalid(fields);
        const out = await putGithubApp(deps, {
          app_id: appId,
          slug: slug as string,
          ...(b.private_key !== undefined ? { private_key: b.private_key as string } : {}),
          ...(b.webhook_secret !== undefined ? { webhook_secret: b.webhook_secret as string } : {}),
          ...(b.client_id !== undefined ? { client_id: b.client_id as string } : {}),
          ...(b.client_secret !== undefined ? { client_secret: b.client_secret as string } : {}),
        });
        await (await dbOf(deps)).batch([auditStmt(deps, { actor: { userId: authOf(ctx).user.id, asInstanceAdmin: true }, action: "github_app.update", target: "instance", detail: { app_id: out.app_id, slug: out.slug } })]);
        return json(out);
      }),
    ),
  );

  const orgRoute = (h: (deps: Deps, params: Record<string, string>, orgId: string) => Promise<unknown>) =>
    withRetryAfter(
      requireSession(deps, async (ctx) => {
        const { user } = authOf(ctx);
        const { org } = await orgAccess(deps, user, ctx.params.org ?? "");
        return json(await h(deps, ctx.params, org.id));
      }),
    );

  r.get("/api/orgs/:org/github/installations", orgRoute(async (d, _p, orgId) => ({ items: await listInstallations(d, orgId) })));
  r.get(
    "/api/orgs/:org/github/installations/:id/repos",
    orgRoute(async (d, p, orgId) => {
      if (!INSTALL_RE.test(p.id ?? "")) throw invalid({ id: "pattern" });
      return { items: await listInstallationRepos(d, orgId, p.id as string) };
    }),
  );

  // An org admin starts connecting an installation; GitHub redirects back to /api/github/setup with the state.
  r.post(
    "/api/orgs/:org/github/connect",
    withRetryAfter(
      requireSession(deps, async (ctx) => {
        const { user } = authOf(ctx);
        const { org } = await orgAccess(deps, user, ctx.params.org ?? "", "org.update");
        return json(await startConnect(deps, org.id, user.id));
      }),
    ),
  );

  r.get(
    "/api/github/setup",
    withRetryAfter(
      requireSession(deps, async (ctx) => {
        const { user } = authOf(ctx);
        const id = ctx.url.searchParams.get("installation_id") ?? "";
        if (!INSTALL_RE.test(id)) throw invalid({ installation_id: "pattern" });
        const orgId = await completeConnect(deps, user.id, id, ctx.url.searchParams.get("state") ?? "", ctx.url.searchParams.get("code") ?? "");
        const row = await (await dbOf(deps)).first<{ slug: string }>("SELECT slug FROM orgs WHERE id = ?", [orgId]);
        if (!row) throw new AppError(404, "not_found", "not found");
        await audit(deps, { actor: { userId: user.id }, orgId, action: "github.installation.connect", target: id });
        return new Response(null, { status: 302, headers: { location: `${ctx.basePath}/${row.slug}/settings/general`, "cache-control": "no-store" } });
      }),
    ),
  );
}
