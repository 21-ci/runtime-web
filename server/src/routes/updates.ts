// Instance-admin view of available releases, the toggle for the check, and whether the node sends telemetry.

import type { Deps } from "../app.ts";
import { audit, auditStmt } from "../audit/audit.ts";
import { authOf, requireAdmin } from "../auth/middleware.ts";
import { dbOf } from "../auth/types.ts";
import { invalid } from "../http/errors.ts";
import { json, readJson } from "../http/json.ts";
import type { Router } from "../http/router.ts";
import { telemetryView } from "../telemetry/telemetry.ts";
import { applyUpdate, reauthenticate } from "../updates/apply.ts";
import { setVulnScanStmt } from "../notices/notices.ts";
import { LEVELS, setAutoLockStmt, type Level } from "../vulns/policy.ts";
import { checkNow, setEnabledStmts, syncNotices, updatesView } from "../updates/updates.ts";

export function registerUpdates(r: Router, deps: Deps): void {
  r.get(
    "/api/admin/updates",
    requireAdmin(deps, async () => json(await updatesView(deps))),
  );

  r.put(
    "/api/admin/updates",
    requireAdmin(deps, async (ctx) => {
      const { enabled, vuln_scan_enabled: scan, auto_lock_default: lock } = await readJson<{ enabled?: unknown; vuln_scan_enabled?: unknown; auto_lock_default?: unknown }>(ctx.req);
      if (enabled !== undefined && typeof enabled !== "boolean") throw invalid({ enabled: "must_be_boolean" });
      if (scan !== undefined && typeof scan !== "boolean") throw invalid({ vuln_scan_enabled: "must_be_boolean" });
      let autoLock: { enabled: boolean; level: Level } | undefined;
      if (lock !== undefined) {
        const l = lock as { enabled?: unknown; level?: unknown } | null;
        if (typeof l !== "object" || l === null || typeof l.enabled !== "boolean" || !LEVELS.includes(l.level as Level)) {
          throw invalid({ auto_lock_default: "must_be_enabled_and_level" });
        }
        autoLock = { enabled: l.enabled, level: l.level as Level };
      }
      if (enabled === undefined && scan === undefined && autoLock === undefined) throw invalid({ enabled: "required" });
      const db = await dbOf(deps);
      await db.batch([
        ...(enabled === undefined ? [] : setEnabledStmts(enabled)),
        ...(scan === undefined ? [] : [setVulnScanStmt(scan)]),
        ...(autoLock === undefined ? [] : [setAutoLockStmt(autoLock)]),
        auditStmt(deps, {
          actor: { userId: authOf(ctx).user.id, asInstanceAdmin: true },
          action: "updates.configure",
          target: "instance",
          detail: { ...(enabled === undefined ? {} : { enabled }), ...(scan === undefined ? {} : { vuln_scan_enabled: scan }), ...(autoLock === undefined ? {} : { auto_lock_default: autoLock }) },
        }),
      ]);
      // Notices follow the switches at once (reads never rebuild them).
      if (scan !== undefined || enabled !== undefined) await syncNotices(deps, deps.fetch ?? globalThis.fetch, scan !== undefined, scan !== undefined);
      return json(await updatesView(deps));
    }),
  );

  r.post(
    "/api/admin/updates/apply",
    requireAdmin(deps, async (ctx) => {
      const body = await readJson<{ version?: unknown; password?: unknown; code?: unknown }>(ctx.req);
      const userId = authOf(ctx).user.id;
      await reauthenticate(deps, userId, body);
      const applied = await applyUpdate(deps, body.version);
      await audit(deps, {
        actor: { userId, asInstanceAdmin: true },
        action: "updates.apply",
        target: "instance",
        detail: { version: applied.version, mode: applied.mode, sha256: applied.sha256 },
      });
      return json(applied, 202);
    }),
  );

  r.post(
    "/api/admin/updates/check",
    requireAdmin(deps, async () => {
      await checkNow(deps);
      return json(await updatesView(deps));
    }),
  );

  r.get(
    "/api/admin/telemetry",
    requireAdmin(deps, async () => json(await telemetryView(deps))),
  );
}
