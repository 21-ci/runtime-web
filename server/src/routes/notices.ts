// Notices for every signed-in user: new releases and security advisories, dismissed per user.

import type { Deps } from "../app.ts";
import { authOf, requireSession } from "../auth/middleware.ts";
import { dbOf } from "../auth/types.ts";
import { notFound } from "../http/errors.ts";
import { json } from "../http/json.ts";
import type { Router } from "../http/router.ts";
import { dismissNotice, listNotices } from "../notices/notices.ts";

export function registerNotices(r: Router, deps: Deps): void {
  r.get(
    "/api/notices",
    requireSession(deps, async (ctx) => {
      return json({ items: await listNotices(await dbOf(deps), authOf(ctx).user.id) });
    }),
  );

  r.post(
    "/api/notices/:id/dismiss",
    requireSession(deps, async (ctx) => {
      if (!(await dismissNotice(await dbOf(deps), authOf(ctx).user.id, ctx.params.id ?? "", deps.now()))) throw notFound();
      return new Response(null, { status: 204 });
    }),
  );
}
