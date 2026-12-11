// Runtime connection (GET/PUT/DELETE /api/runtime). Reading needs a session (the URL only for instance
// admins); attaching or detaching a runtime needs an instance admin who signed in recently, because the
// stored operator token gives the console full control of that node.

import type { Deps } from "../app.ts";
import { audit } from "../audit/audit.ts";
import { authOf, requireSession } from "../auth/middleware.ts";
import { AppError, conflict, forbidden } from "../http/errors.ts";
import { json, readJson } from "../http/json.ts";
import type { RequestContext, Router } from "../http/router.ts";
import { ensureFirstOrg } from "../orgs/orgs.ts";
import { embeddedView, type RuntimeView } from "../runtime/connection.ts";

/** A session older than this must sign in again before it may change the runtime connection. */
export const RECENT_AUTH_MS = 15 * 60_000;

export function registerRuntime(r: Router, deps: Deps): void {
  r.get(
    "/api/runtime",
    requireSession(deps, async (ctx) => {
      const v: RuntimeView = deps.runtimeConnector ? await deps.runtimeConnector.view() : await embeddedView(deps);
      if (!authOf(ctx).user.instanceAdmin) delete v.url;
      return json(v);
    }),
  );

  /** Instance admin, recent sign-in, standalone mode only. */
  const change = (h: (ctx: RequestContext, conn: NonNullable<Deps["runtimeConnector"]>) => Promise<Response>) =>
    requireSession(
      deps,
      async (ctx) => {
        const conn = deps.runtimeConnector;
        if (!conn) throw conflict("mode_embedded", "this console runs on its runtime; the connection cannot be changed");
        if (deps.now() - authOf(ctx).session.createdAt > RECENT_AUTH_MS) {
          throw forbidden("reauth_required", "sign in again to change the runtime connection");
        }
        return h(ctx, conn);
      },
      { admin: true },
    );

  r.put(
    "/api/runtime",
    change(async (ctx, conn) => {
      const body = await readJson<{ url?: unknown; token?: unknown }>(ctx.req);
      const { user } = authOf(ctx);
      const v = await conn.connect(body.url, body.token);
      await audit(deps, { actor: { userId: user.id }, action: "runtime.connect", target: v.url ?? "", detail: { version: v.version ?? null } });
      // Setup creates the first org only when a runtime was reachable; retry now that one is.
      await ensureFirstOrg(deps, user).catch((e: unknown) => console.error("runtime: first org not created", String(e)));
      return json(v);
    }),
  );

  r.delete(
    "/api/runtime",
    change(async (ctx, conn) => {
      const { user } = authOf(ctx);
      const before = await conn.view();
      if (!before.connected) throw new AppError(404, "not_found", "no runtime connected");
      const v = await conn.disconnect();
      await audit(deps, { actor: { userId: user.id }, action: "runtime.disconnect", target: before.url ?? "" });
      return json(v);
    }),
  );
}
