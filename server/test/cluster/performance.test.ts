import { describe, expect, it } from "vitest";
import { createApp, world } from "../apps/helpers.ts";
import { FakeRtCtl } from "../fakes/rtctl.ts";
import type { CtlReq } from "../../src/runtime/types.ts";

async function setup(status = 200) {
  const fake = new FakeRtCtl();
  const calls: CtlReq[] = [];
  const original = fake.op.bind(fake);
  fake.op = async (req) => {
    if (!req.path.endsWith("/ingress") && !req.path.endsWith("/performance")) return original(req);
    calls.push(req);
    return { status, headers: { location: "https://private.test", "x-rt-private": "secret" }, body: status >= 400 ? { error: { code: "stale_generation", message: "stale" } } : { generation: 2, targets: [], instances: [], history: [] } };
  };
  return { w: await world({ fake }), calls };
}

describe("ingress and performance proxies", () => {
  it("requires instance admin on reads and writes", async () => {
    const { w, calls } = await setup();
    const owner = await w.user("owner@example.test", "owner");
    for (const path of ["ingress", "performance"]) expect((await owner.call("GET", `/api/admin/cluster/${path}`)).status).toBe(403);
    expect((await owner.call("PUT", "/api/admin/cluster/ingress", { node_id: "n1", enabled: false, generation: 1 })).status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("forwards only the ingress contract and audits successful changes", async () => {
    const { w, calls } = await setup();
    const body = { node_id: "node-01", enabled: false, generation: 1 };
    const res = await w.admin.call("PUT", "/api/admin/cluster/ingress", body);
    expect(res.status).toBe(200);
    expect(calls[0]).toMatchObject({ method: "PUT", path: "/v1/cluster/ingress", body });
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-rt-private")).toBeNull();
    const rows = await w.app.deps.storage.db.all<{ action: string; target: string; data: string }>("SELECT action, target, data FROM audit WHERE action = 'cluster.ingress.update'");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: "cluster.ingress.update", target: "node-01" });
    const auditRow = rows[0];
    if (!auditRow) throw new Error("expected ingress audit row");
    expect(JSON.parse(auditRow.data)).toEqual({ enabled: false, generation: 1 });
    for (const path of ["ingress", "performance"]) expect((await w.admin.call("GET", `/api/admin/cluster/${path}`)).status).toBe(200);
  });

  it("rejects malformed, unsafe and URL-bearing mutations before runtime", async () => {
    const { w, calls } = await setup();
    for (const body of [null, [], {}, { node_id: 1, enabled: true, generation: 0 }, { node_id: "n1", enabled: "true", generation: 0 }, { node_id: "n1", enabled: true, generation: -1 }, { node_id: "n1", enabled: true, generation: 0.5 }, { node_id: "n1", enabled: true, generation: Number.MAX_SAFE_INTEGER + 1 }, { node_id: "n1", enabled: true, generation: 0, url: "https://private.test" }]) {
      expect((await w.admin.call("PUT", "/api/admin/cluster/ingress", body)).status).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  it.each([400, 403, 409, 503])("preserves runtime %s without audit or private headers", async (status) => {
    const { w } = await setup(status);
    const res = await w.admin.call("PUT", "/api/admin/cluster/ingress", { node_id: "n1", enabled: true, generation: 0 });
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ error: { code: "stale_generation" } });
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-rt-private")).toBeNull();
    expect(await w.app.deps.storage.db.all("SELECT action FROM audit WHERE action = 'cluster.ingress.update'")).toEqual([]);
  });

  it("authorizes app reads before forwarding with the tenant key and redacts other services", async () => {
    const { w } = await setup();
    const owner = await w.user("owner@example.test", "owner");
    await createApp(owner);
    const row = await w.app.deps.storage.db.first<{ service_id: string }>("SELECT service_id FROM app_index WHERE slug = 'hello'");
    if (!row) throw new Error("expected created app index entry");
    const id = row.service_id;
    const calls: CtlReq[] = [];
    const original = w.fake.tenant.bind(w.fake);
    w.fake.tenant = async (key, req) => {
      if (!req.path.endsWith("/performance")) return original(key, req);
      calls.push(req);
      return { status: 200, headers: { "x-private": "secret" }, body: { pressure: "private pressure", services: [{ service_id: id, ready: 1, target: 2, queued: 3, running: 4, reason: "demand" }, { service_id: "other", ready: 9 }], history: [] } };
    };
    const outsider = await w.user("outsider@example.test", null);
    expect((await outsider.call("GET", `/api/apps/${id}/performance`)).status).toBe(404);
    const denied = await w.user("denied@example.test", "member");
    expect((await denied.call("GET", `/api/apps/${id}/performance`)).status).toBe(404);
    expect(calls).toEqual([]);
    const res = await owner.call("GET", `/api/apps/${id}/performance`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ pressure: "redacted", services: [{ service_id: id, ready: 1, target: 2, queued: 3, running: 4, reason: "demand" }], history: [] });
    expect(calls[0]?.path).toBe(`/v1/services/${id}/performance`);
    expect(res.headers.get("x-private")).toBeNull();
    const viewer = await w.user("viewer@example.test", "member", { default: "viewer" });
    expect((await viewer.call("GET", `/api/apps/${id}/performance`)).status).toBe(200);
    expect((await viewer.call("GET", "/api/orgs/acme/apps/hello/performance")).status).toBe(200);
    w.fake.tenant = async (key, req) => req.path.endsWith("/performance")
      ? { status: 503, headers: { location: "https://private.test" }, body: { error: { code: "unavailable", message: "disabled" } } }
      : original(key, req);
    const unavailable = await viewer.call("GET", `/api/apps/${id}/performance`);
    expect(unavailable.status).toBe(502);
    expect(await unavailable.json()).toMatchObject({ error: { code: "runtime_unavailable" } });
    expect(unavailable.headers.get("location")).toBeNull();
  });
});
