// Telegram notifications: instance-admin settings and test send, and the org-token route local services call.

import type { Deps } from "../app.ts";
import { auditStmt } from "../audit/audit.ts";
import { authOf, requireAdmin, requireSession, withRetryAfter } from "../auth/middleware.ts";
import { dbOf } from "../auth/types.ts";
import { forbidden, invalid } from "../http/errors.ts";
import { json, noContent, readJson } from "../http/json.ts";
import type { Router } from "../http/router.ts";
import { bearerOf } from "../keys/bearer.ts";
import { NOTIFY_SCOPE } from "../keys/keys.ts";
import { orgAccess } from "../orgs/members.ts";
import { getTelegram, ORG_TEXT_MAX, parseTelegramPatch, putTelegram, sendFromOrg, sendTest } from "../notify/telegram.ts";

export function registerTelegram(r: Router, deps: Deps): void {
  r.get("/api/admin/telegram", requireAdmin(deps, withRetryAfter(async () => json(await getTelegram(deps)))));

  r.put(
    "/api/admin/telegram",
    requireAdmin(
      deps,
      withRetryAfter(async (ctx) => {
        const patch = parseTelegramPatch(await readJson<unknown>(ctx.req));
        const out = await putTelegram(deps, patch);
        // The detail names what changed, never the token or the chat id.
        await (await dbOf(deps)).batch([
          auditStmt(deps, {
            actor: { userId: authOf(ctx).user.id, asInstanceAdmin: true },
            action: "telegram.update",
            target: "instance",
            detail: { token_changed: patch.bot_token !== undefined, chat_changed: patch.chat_id !== undefined, events: patch.events ?? {}, load: patch.load ?? {} },
          }),
        ]);
        return json(out);
      }),
    ),
  );

  r.post(
    "/api/admin/telegram/test",
    requireAdmin(
      deps,
      withRetryAfter(async () => {
        await sendTest(deps);
        return noContent();
      }),
    ),
  );

  // Token-only: a session user (even an owner) is refused, the scope is the grant.
  r.post(
    "/api/orgs/:org/notify/telegram",
    withRetryAfter(
      requireSession(deps, async (ctx) => {
        const { user } = authOf(ctx);
        const token = bearerOf(user);
        if (!token || !token.scopes.includes(NOTIFY_SCOPE)) throw forbidden("forbidden", "a token with the notify scope is required");
        const { org } = await orgAccess(deps, user, ctx.params.org ?? "");
        const b = await readJson<{ text?: unknown }>(ctx.req);
        if (typeof b.text !== "string" || b.text.trim() === "") throw invalid({ text: "required" });
        if (b.text.length > ORG_TEXT_MAX) throw invalid({ text: "too_long" });
        await sendFromOrg(deps, org, token.name, b.text.trim());
        return noContent();
      }),
    ),
  );
}
