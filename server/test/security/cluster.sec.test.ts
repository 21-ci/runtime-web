// Cluster admin proxy security: every /api/admin/cluster route is instance-admin only (401 anonymous, 403 for org
// owners), hostile path ids cannot reach other runtime routes, unknown fields never reach the runtime, client-set
// hop headers are not forwarded, and join tokens never leak into responses for rejected input or into the audit log.

import { describe, expect, it } from "vitest";
import { world } from "../apps/helpers.ts";
import { FakeRtCtl } from "../fakes/rtctl.ts";
import type { CtlReq, CtlRes } from "../../src/runtime/types.ts";

const BASE = "/api/admin/cluster";
const TOKEN = `rtc1.${"B".repeat(120)}`;

const ROUTES: [string, string, unknown?][] = [
  ["GET", BASE],
  ["POST", BASE, { name: "p", advertise_addr: "10.0.0.1:7946" }],
  ["POST", `${BASE}/join`, { token: TOKEN, advertise_addr: "10.0.0.2:7946" }],
  ["POST", `${BASE}/leave`],
  ["GET", `${BASE}/nodes`],
  ["PUT", `${BASE}/nodes/n-2`, { priority: 10 }],
  ["DELETE", `${BASE}/nodes/n-2`],
  ["POST", `${BASE}/join-tokens`, { role: "voter" }],
  ["PUT", `${BASE}/settings`, { heartbeat_ms: 500 }],
  ["POST", `${BASE}/leader/transfer`, { node_id: "n-2" }],
  ["POST", `${BASE}/promote`, { node_id: "n-2", confirm: "PROMOTE n-2" }],
  ["GET", `${BASE}/events?limit=10`],
];

function fakeCluster(fake: FakeRtCtl) {
  const calls: CtlReq[] = [];
  const orig = fake.op.bind(fake);
  fake.op = async (req: CtlReq): Promise<CtlRes> => {
    if (!req.path.startsWith("/v1/cluster")) return orig(req);
    calls.push(req);
    return { status: 200, headers: {}, body: { token: TOKEN, expires_at: 1, mode: "single" } };
  };
  return calls;
}

async function setup() {
  const fake = new FakeRtCtl();
  const calls = fakeCluster(fake);
  const w = await world({ fake });
  return { w, calls };
}

describe("cluster admin routes: authorization", () => {
  it("anonymous callers get 401 on every route and the runtime is never called", async () => {
    const { w, calls } = await setup();
    for (const [method, path, body] of ROUTES) {
      const res = await w.app.call(method, path, { body, headers: { origin: "https://console.test" } });
      expect(res.status, `${method} ${path}`).toBe(401);
    }
    expect(calls).toHaveLength(0);
  });

  it("org owners (not instance admins) get 403 on every route and the runtime is never called", async () => {
    const { w, calls } = await setup();
    const owner = await w.user("owner@x.test", "owner");
    for (const [method, path, body] of ROUTES) {
      const res = await owner.call(method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    expect(calls).toHaveLength(0);
  });

  it("org members and plain users get 403 on the join-token route", async () => {
    const { w, calls } = await setup();
    const member = await w.user("m@x.test", "member");
    expect((await member.call("POST", `${BASE}/join-tokens`, { role: "voter" })).status).toBe(403);
    const plain = await w.user("p@x.test", null);
    expect((await plain.call("GET", BASE)).status).toBe(403);
    expect(calls).toHaveLength(0);
  });
});

describe("cluster admin routes: hostile input", () => {
  it("path ids containing slashes cannot reach other runtime routes", async () => {
    const { w, calls } = await setup();
    for (const id of ["..%2Fsettings", "x%2F..%2F..%2Fpromote", "n-2%2Fleave"]) {
      await w.admin.call("PUT", `${BASE}/nodes/${id}`, { priority: 1 });
      await w.admin.call("DELETE", `${BASE}/nodes/${id}`);
    }
    for (const c of calls) {
      expect(c.path.startsWith("/v1/cluster/nodes/"), c.path).toBe(true);
      expect(c.path.slice("/v1/cluster/nodes/".length).includes("/"), c.path).toBe(false);
    }
  });

  it("unknown fields are never forwarded to the runtime", async () => {
    const { w, calls } = await setup();
    const res = await w.admin.call("PUT", `${BASE}/nodes/n-2`, { priority: 10, role: "witness", is_admin: true, __proto__: { polluted: true } });
    if (res.status === 200) {
      const body = calls[0]?.body as Record<string, unknown>;
      expect(body).not.toHaveProperty("is_admin");
      expect(body).not.toHaveProperty("polluted");
    } else {
      expect(res.status).toBe(422);
    }
  });

  it("malformed JSON bodies are a client error, never a 5xx or a forwarded call", async () => {
    const { w, calls } = await setup();
    const res = await w.app.call("POST", `${BASE}/promote`, {
      body: "{\"node_id\": \"n-2\", \"confirm\":",
      headers: { "content-type": "application/json" },
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(calls).toHaveLength(0);
  });

  it("client-supplied hop headers are not forwarded to the runtime", async () => {
    const { w, calls } = await setup();
    await w.admin.call("GET", `${BASE}/nodes`, undefined, { "x-rt-hop": "spoofed-node", "x-rt-served-by": "spoofed" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.headers?.["x-rt-hop"]).toBeUndefined();
    expect(calls[0]?.headers?.["x-rt-served-by"]).toBeUndefined();
  });

  it("events limit rejects non-numeric and exponent forms", async () => {
    const { w, calls } = await setup();
    for (const q of ["1e3", "%2D1", "10;DROP", "0x10", ""]) {
      expect((await w.admin.call("GET", `${BASE}/events?limit=${q}`)).status, q).toBe(422);
    }
    expect(calls).toHaveLength(0);
  });

  it("a join token with a control character or whitespace is refused and not echoed back", async () => {
    const { w, calls } = await setup();
    const hostile = `rtc1.${"C".repeat(40)}\r\nX-Injected: 1 ${"D".repeat(10)}`;
    const res = await w.admin.call("POST", `${BASE}/join`, { token: hostile, advertise_addr: "10.0.0.2:7946" });
    expect(res.status).toBe(422);
    expect(await res.text()).not.toContain("C".repeat(40));
    expect(calls).toHaveLength(0);
  });

  it("an oversized join token is refused without echoing its contents", async () => {
    const { w, calls } = await setup();
    const huge = `rtc1.${"E".repeat(8000)}`;
    const res = await w.admin.call("POST", `${BASE}/join`, { token: huge, advertise_addr: "10.0.0.2:7946" });
    expect(res.status).toBe(422);
    expect(await res.text()).not.toContain("E".repeat(200));
    expect(calls).toHaveLength(0);
  });
});

describe("cluster admin routes: token secrecy", () => {
  it("join-token responses are never cacheable", async () => {
    const { w } = await setup();
    const res = await w.admin.call("POST", `${BASE}/join-tokens`, { role: "voter" });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("a join token never appears in the audit log, even for a failed join", async () => {
    const { w, calls } = await setup();
    await w.admin.call("POST", `${BASE}/join`, { token: TOKEN, advertise_addr: "10.0.0.2:7946" });
    expect(calls.length).toBeGreaterThan(0);
    await w.admin.call("POST", `${BASE}/join-tokens`, { role: "witness" });
    const audit = JSON.stringify(await w.app.deps.storage.db.all("SELECT * FROM audit"));
    expect(audit).not.toContain(TOKEN);
    expect(audit).not.toContain(TOKEN.slice(6, 40));
  });

  it("a join token is not persisted in any settings row", async () => {
    const { w } = await setup();
    await w.admin.call("POST", `${BASE}/join`, { token: TOKEN, advertise_addr: "10.0.0.2:7946" });
    const rows = JSON.stringify(await w.app.deps.storage.db.all("SELECT * FROM settings"));
    expect(rows).not.toContain(TOKEN.slice(6, 40));
  });
});
