import { describe, expect, it } from "vitest";
import { world } from "../apps/helpers.ts";
import { FakeRtCtl } from "../fakes/rtctl.ts";
import type { CtlReq } from "../../src/runtime/types.ts";

async function setup(status = 201) {
  const fake = new FakeRtCtl();
  const calls: CtlReq[] = [];
  const original = fake.op.bind(fake);
  fake.op = async (req) => {
    if (!req.path.includes("/cluster/migrations") && !req.path.endsWith("/placement") && !req.path.endsWith("/placements")) return original(req);
    calls.push(req);
    return { status, headers: {}, body: status >= 400 ? { error: { code: "migration_in_progress", message: "busy" } } : { id: "m1", state: "preparing" } };
  };
  return { w: await world({ fake }), calls };
}
describe("admin migration proxy", () => {
  it("forwards start and dry-run statuses and audits accepted operations in the real database", async () => {
    const { w, calls } = await setup();
    const res = await w.admin.call("POST", "/api/admin/services/app1/cluster/migrations", { to: "n2", include_queues: true });
    expect(res.status).toBe(201);
    expect(calls[0]).toMatchObject({ method: "POST", path: "/v1/services/app1/cluster/migrations", body: { to: "n2", include_queues: true } });
    const rows = await w.app.deps.storage.db.all<{ action: string; target: string }>("SELECT action, target FROM audit WHERE action = 'app.migration.start'");
    expect(rows).toEqual([{ action: "app.migration.start", target: "app1" }]);
    const dry = await setup(202);
    expect((await dry.w.admin.call("POST", "/api/admin/services/app1/cluster/migrations", { to: "n2", dry_run: true })).status).toBe(202);
    expect(dry.calls[0]?.body).toEqual({ to: "n2", dry_run: true });
  });
  it("requires instance admin even for org owners, for all operations", async () => {
    const { w, calls } = await setup();
    const owner = await w.user("owner@example.test", "owner");
    for (const [method, path, body] of [
      ["GET", "/api/admin/cluster/placements", undefined],
      ["GET", "/api/admin/services/app1/cluster/migrations", undefined],
      ["GET", "/api/admin/services/app1/cluster/migrations/m1", undefined],
      ["POST", "/api/admin/services/app1/cluster/migrations", { to: "n2" }],
      ["POST", "/api/admin/services/app1/cluster/migrations/m1/abort", undefined],
      ["POST", "/api/admin/services/app1/cluster/migrations/m1/rollback", undefined],
      ["PUT", "/api/admin/services/app1/placement", { pinned: true }],
    ] as const) expect((await owner.call(method, path, body)).status).toBe(403);
    expect(calls).toEqual([]);
  });
  it("validates mutation shapes before forwarding and never audits rejected runtime actions", async () => {
    const { w, calls } = await setup(409);
    for (const body of [{ to: "" }, { to: "n2", handoff: "yes" }, { to: "n2", max_lag_bytes: -1 }, { to: "n2", max_hold_ms: 0.5 }]) {
      expect((await w.admin.call("POST", "/api/admin/services/app1/cluster/migrations", body)).status).toBe(422);
    }
    expect((await w.admin.call("PUT", "/api/admin/services/app1/placement", { standbys: [3] })).status).toBe(422);
    expect(calls).toEqual([]);
    expect((await w.admin.call("POST", "/api/admin/services/app1/cluster/migrations", { to: "n2" })).status).toBe(409);
    expect(await w.app.deps.storage.db.all("SELECT action FROM audit WHERE action = 'app.migration.start'")).toEqual([]);
  });
  it("forwards placement, history, progress, abort and rollback with audit", async () => {
    const { w, calls } = await setup(200);
    for (const path of ["/api/admin/cluster/placements", "/api/admin/services/app1/cluster/migrations", "/api/admin/services/app1/cluster/migrations/m1"]) expect((await w.admin.call("GET", path)).status).toBe(200);
    expect((await w.admin.call("PUT", "/api/admin/services/app1/placement", { standbys: ["n2"], pinned: true })).status).toBe(200);
    for (const action of ["abort", "rollback"]) expect((await w.admin.call("POST", `/api/admin/services/app1/cluster/migrations/m1/${action}`)).status).toBe(200);
    expect(calls.map((c) => c.path)).toEqual(["/v1/cluster/placements", "/v1/services/app1/cluster/migrations", "/v1/services/app1/cluster/migrations/m1", "/v1/services/app1/placement", "/v1/services/app1/cluster/migrations/m1/abort", "/v1/services/app1/cluster/migrations/m1/rollback"]);
    const audit = await w.app.deps.storage.db.all<{ action: string }>("SELECT action FROM audit WHERE action LIKE 'app.migration.%' OR action = 'app.placement.update'");
    expect(audit.map((a) => a.action).sort()).toEqual(["app.migration.abort", "app.migration.rollback", "app.placement.update"]);
  });
});
