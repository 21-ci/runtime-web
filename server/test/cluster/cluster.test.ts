// Instance-admin cluster proxy (/api/admin/cluster*): each route forwards to the runtime's /v1/cluster* control
// API, validates bodies with the contract limits, maps runtime errors 1:1 (status + code), audits every mutation
// without the join token, and keeps join-token responses out of caches. Real DB and HTTP routes; fake runtime.

import { describe, expect, it } from "vitest";
import { errOf, world, type World } from "../apps/helpers.ts";
import { FakeRtCtl } from "../fakes/rtctl.ts";
import type { CtlReq, CtlRes } from "../../src/runtime/types.ts";

const BASE = "/api/admin/cluster";
const TOKEN = `rtc1.${"A".repeat(120)}`;

interface Canned {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

/**
 * Routes every /v1/cluster* control call to `answers` (keyed "METHOD path"); unanswered calls get a 200 `{}`.
 * Every call the server makes is recorded in `calls`, so tests can assert what reached the runtime.
 */
function fakeCluster(fake: FakeRtCtl) {
  const calls: CtlReq[] = [];
  const answers = new Map<string, Canned>();
  const orig = fake.op.bind(fake);
  fake.op = async (req: CtlReq): Promise<CtlRes> => {
    if (!req.path.startsWith("/v1/cluster")) return orig(req);
    calls.push(req);
    const a = answers.get(`${req.method} ${req.path}`) ?? { status: 200, body: {} };
    return { status: a.status, headers: a.headers ?? {}, body: a.body ?? null };
  };
  return { calls, answers };
}

async function setup() {
  const fake = new FakeRtCtl();
  const rt = fakeCluster(fake);
  const w = await world({ fake });
  return { w, ...rt };
}

const auditActions = async (w: World) =>
  (await w.app.deps.storage.db.all<{ action: string }>("SELECT action FROM audit ORDER BY ts")).map((r) => r.action);

describe("admin cluster proxy: forwarding", () => {
  it("GET /api/admin/cluster returns the runtime view unchanged", async () => {
    const { w, answers } = await setup();
    const view = { mode: "cluster", node_id: "n1", leader_id: "n1", epoch: 3, term: 7, quorum: true, nodes: [] };
    answers.set("GET /v1/cluster", { status: 200, body: view });
    const res = await w.admin.call("GET", BASE);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(view);
  });

  it("GET nodes, events and heartbeat-free reads forward to the matching runtime path", async () => {
    const { w, calls } = await setup();
    expect((await w.admin.call("GET", `${BASE}/nodes`)).status).toBe(200);
    expect((await w.admin.call("GET", `${BASE}/events?limit=25`)).status).toBe(200);
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /v1/cluster/nodes", "GET /v1/cluster/events"]);
    expect(calls[1]?.query).toMatchObject({ limit: 25 });
  });

  it("create forwards the body and audits cluster.create", async () => {
    const { w, calls, answers } = await setup();
    answers.set("POST /v1/cluster", { status: 201, body: { mode: "cluster", node_id: "n1" } });
    const res = await w.admin.call("POST", BASE, { name: "prod", advertise_addr: "10.0.0.1:7946", region: "eu", priority: 80 });
    expect(res.status).toBe(201);
    expect(calls[0]?.body).toMatchObject({ name: "prod", advertise_addr: "10.0.0.1:7946", region: "eu", priority: 80 });
    expect(await auditActions(w)).toContain("cluster.create");
  });

  it("a runtime mutation that fails is not audited as success", async () => {
    const { w, answers } = await setup();
    answers.set("POST /v1/cluster", { status: 409, body: { error: { code: "cluster_already_member", message: "x" } } });
    const res = await w.admin.call("POST", BASE, { name: "prod", advertise_addr: "10.0.0.1:7946" });
    expect(res.status).toBe(409);
    expect(await auditActions(w)).not.toContain("cluster.create");
  });

  it("join forwards the token and address, answers 202 and audits cluster.join", async () => {
    const { w, calls, answers } = await setup();
    answers.set("POST /v1/cluster/join", { status: 202, body: { state: "joining" } });
    const res = await w.admin.call("POST", `${BASE}/join`, { token: TOKEN, address: "node.example.com:7000", advertise_addr: "10.0.0.2:7946" });
    expect(res.status).toBe(202);
    expect(calls[0]?.body).toMatchObject({ token: TOKEN, address: "node.example.com:7000", advertise_addr: "10.0.0.2:7946" });
    expect(await auditActions(w)).toContain("cluster.join");
  });

  it("leave forwards to the runtime and audits cluster.leave", async () => {
    const { w, calls, answers } = await setup();
    answers.set("POST /v1/cluster/leave", { status: 202, body: {} });
    expect((await w.admin.call("POST", `${BASE}/leave`)).status).toBe(202);
    expect(calls.map((c) => c.path)).toEqual(["/v1/cluster/leave"]);
    expect(await auditActions(w)).toContain("cluster.leave");
  });

  it("node update forwards the patch to the node path and audits cluster.node.update", async () => {
    const { w, calls } = await setup();
    const res = await w.admin.call("PUT", `${BASE}/nodes/n-2`, { priority: 10, weight: 3, drain: true });
    expect(res.status).toBe(200);
    expect(calls[0]).toMatchObject({ method: "PUT", path: "/v1/cluster/nodes/n-2", body: { priority: 10, weight: 3, drain: true } });
    expect(await auditActions(w)).toContain("cluster.node.update");
  });

  it("node remove forwards DELETE and audits cluster.node.remove", async () => {
    const { w, calls } = await setup();
    expect((await w.admin.call("DELETE", `${BASE}/nodes/n-2`)).status).toBe(204);
    expect(calls[0]).toMatchObject({ method: "DELETE", path: "/v1/cluster/nodes/n-2" });
    expect(await auditActions(w)).toContain("cluster.node.remove");
  });

  it("settings update forwards the patch and audits cluster.settings.update", async () => {
    const { w, calls } = await setup();
    expect((await w.admin.call("PUT", `${BASE}/settings`, { expose_heartbeat: true, heartbeat_ms: 500, election_timeout_ms: 4000 })).status).toBe(200);
    expect(calls[0]).toMatchObject({ method: "PUT", path: "/v1/cluster/settings", body: { expose_heartbeat: true, heartbeat_ms: 500, election_timeout_ms: 4000 } });
    expect(await auditActions(w)).toContain("cluster.settings.update");
  });

  it("leader transfer forwards the target and audits cluster.leader.transfer", async () => {
    const { w, calls } = await setup();
    expect((await w.admin.call("POST", `${BASE}/leader/transfer`, { node_id: "n-2" })).status).toBe(200);
    expect(calls[0]).toMatchObject({ path: "/v1/cluster/leader/transfer", body: { node_id: "n-2" } });
    expect(await auditActions(w)).toContain("cluster.leader.transfer");
  });

  it("promote passes the typed confirmation through byte for byte and audits cluster.promote", async () => {
    const { w, calls } = await setup();
    expect((await w.admin.call("POST", `${BASE}/promote`, { node_id: "n-2", confirm: "PROMOTE n-2" })).status).toBe(200);
    expect(calls[0]).toMatchObject({ path: "/v1/cluster/promote", body: { node_id: "n-2", confirm: "PROMOTE n-2" } });
    expect(await auditActions(w)).toContain("cluster.promote");
  });

  it("a runtime confirmation_mismatch on promote reaches the client as 422 with its code", async () => {
    const { w, answers } = await setup();
    answers.set("POST /v1/cluster/promote", { status: 422, body: { error: { code: "confirmation_mismatch", message: "bad" } } });
    const res = await w.admin.call("POST", `${BASE}/promote`, { node_id: "n-2", confirm: "promote n-2" });
    expect(res.status).toBe(422);
    expect((await errOf(res)).code).toBe("confirmation_mismatch");
    expect(await auditActions(w)).not.toContain("cluster.promote");
  });
});

describe("admin cluster proxy: runtime errors map 1:1", () => {
  const cases: [string, number, string][] = [
    ["cluster_not_enabled", 409, "cluster_not_enabled"],
    ["cluster_protocol_mismatch", 409, "cluster_protocol_mismatch"],
    ["node_not_found", 404, "node_not_found"],
    ["no_quorum", 503, "no_quorum"],
    ["cluster_unreachable", 502, "cluster_unreachable"],
    ["cluster_ca_mismatch", 400, "cluster_ca_mismatch"],
    ["join_token_expired", 400, "join_token_expired"],
  ];
  for (const [code, status, expected] of cases) {
    it(`${code} keeps status ${status} and code`, async () => {
      const { w, answers } = await setup();
      answers.set("GET /v1/cluster", { status, body: { error: { code, message: "m" } } });
      const res = await w.admin.call("GET", BASE);
      expect(res.status).toBe(status);
      expect((await errOf(res)).code).toBe(expected);
    });
  }

  it("not_leader is a 503 with the leader id and never a redirect", async () => {
    const { w, answers } = await setup();
    answers.set("PUT /v1/cluster/nodes/n-2", {
      status: 503,
      body: { error: { code: "not_leader", message: "m", details: { leader_id: "n-1" } } },
    });
    const res = await w.admin.call("PUT", `${BASE}/nodes/n-2`, { priority: 5 });
    expect(res.status).toBe(503);
    expect(res.headers.get("location")).toBeNull();
    const e = await errOf(res);
    expect(e.code).toBe("not_leader");
    expect(e.details).toEqual({ leader_id: "n-1" });
  });

  it("a runtime 307 is not relayed", async () => {
    const { w, answers } = await setup();
    answers.set("PUT /v1/cluster/nodes/n-2", {
      status: 307,
      headers: { location: "https://leader.example.com/x" },
      body: { error: { code: "not_leader", message: "m" } },
    });
    const res = await w.admin.call("PUT", `${BASE}/nodes/n-2`, { priority: 5 });
    expect(res.status).not.toBe(307);
    expect(res.headers.get("location")).toBeNull();
  });
});

describe("admin cluster proxy: validation before the runtime", () => {
  it("priority must be an integer 0..100", async () => {
    const { w, calls } = await setup();
    for (const priority of [-1, 101, 1.5, "50", null]) {
      const res = await w.admin.call("PUT", `${BASE}/nodes/n-2`, { priority });
      expect(res.status, String(priority)).toBe(422);
    }
    expect(calls).toHaveLength(0);
    expect((await w.admin.call("PUT", `${BASE}/nodes/n-2`, { priority: 0 })).status).toBe(200);
    expect((await w.admin.call("PUT", `${BASE}/nodes/n-2`, { priority: 100 })).status).toBe(200);
  });

  it("create and join reject priority outside 0..100", async () => {
    const { w, calls } = await setup();
    expect((await w.admin.call("POST", BASE, { name: "p", advertise_addr: "10.0.0.1:7946", priority: 101 })).status).toBe(422);
    expect((await w.admin.call("POST", `${BASE}/join`, { token: TOKEN, advertise_addr: "10.0.0.2:7946", priority: -5 })).status).toBe(422);
    expect(calls).toHaveLength(0);
  });

  it("settings timing must be positive integers", async () => {
    const { w, calls } = await setup();
    for (const body of [{ heartbeat_ms: 0 }, { election_timeout_ms: 0 }, { heartbeat_ms: 1.5 }, { heartbeat_ms: -500 }]) {
      expect((await w.admin.call("PUT", `${BASE}/settings`, body)).status, JSON.stringify(body)).toBe(422);
    }
    expect(calls).toHaveLength(0);
  });

  it("join token longer than 4096 characters is refused before the runtime", async () => {
    const { w, calls } = await setup();
    const long = `rtc1.${"A".repeat(4096)}`;
    const res = await w.admin.call("POST", `${BASE}/join`, { token: long, advertise_addr: "10.0.0.2:7946" });
    expect(res.status).toBe(422);
    expect(calls).toHaveLength(0);
  });

  it("a join token at the 4096-character cap is forwarded", async () => {
    const { w, calls } = await setup();
    const atCap = `rtc1.${"A".repeat(4091)}`;
    expect(atCap.length).toBe(4096);
    expect((await w.admin.call("POST", `${BASE}/join`, { token: atCap, advertise_addr: "10.0.0.2:7946" })).status).toBe(202);
    expect(calls[0]?.body).toMatchObject({ token: atCap });
  });

  it("node address fields reject schemes, paths and userinfo", async () => {
    const { w, calls } = await setup();
    const bad = ["http://10.0.0.1:7946", "node.example.com/path", "10.0.0.1:7946/x", "user@node.example.com", "https://node.example.com"];
    for (const advertise_addr of bad) {
      expect((await w.admin.call("POST", `${BASE}/join`, { token: TOKEN, advertise_addr })).status, advertise_addr).toBe(422);
      expect((await w.admin.call("POST", BASE, { name: "p", advertise_addr })).status, advertise_addr).toBe(422);
    }
    expect(calls).toHaveLength(0);
  });

  it("accepts IP, bracketed IPv6 and DNS addresses with an optional port", async () => {
    const { w } = await setup();
    for (const address of ["1.2.3.4", "[::1]:7946", "node.example.com", "node.example.com:7000"]) {
      expect((await w.admin.call("POST", `${BASE}/join`, { token: TOKEN, address, advertise_addr: "10.0.0.2:7946" })).status, address).toBe(202);
    }
  });

  it("join-token role must be voter, replica or witness and ttl is bounded", async () => {
    const { w, calls } = await setup();
    expect((await w.admin.call("POST", `${BASE}/join-tokens`, { role: "leader" })).status).toBe(422);
    expect((await w.admin.call("POST", `${BASE}/join-tokens`, { role: "voter", ttl_secs: 0 })).status).toBe(422);
    expect((await w.admin.call("POST", `${BASE}/join-tokens`, { role: "voter", ttl_secs: 86401 })).status).toBe(422);
    expect(calls).toHaveLength(0);
    expect((await w.admin.call("POST", `${BASE}/join-tokens`, { role: "witness", ttl_secs: 900 })).status).toBe(200);
  });

  it("node role must be voter, replica or witness", async () => {
    const { w, calls } = await setup();
    expect((await w.admin.call("PUT", `${BASE}/nodes/n-2`, { role: "leader" })).status).toBe(422);
    expect(calls).toHaveLength(0);
  });

  it("events limit must be 1..500", async () => {
    const { w, calls } = await setup();
    for (const q of ["0", "501", "-1", "abc", "1.5"]) {
      expect((await w.admin.call("GET", `${BASE}/events?limit=${q}`)).status, q).toBe(422);
    }
    expect(calls).toHaveLength(0);
    expect((await w.admin.call("GET", `${BASE}/events?limit=1`)).status).toBe(200);
    expect((await w.admin.call("GET", `${BASE}/events?limit=500`)).status).toBe(200);
  });

  it("promote requires node_id and confirm", async () => {
    const { w, calls } = await setup();
    expect((await w.admin.call("POST", `${BASE}/promote`, { node_id: "n-2" })).status).toBe(422);
    expect((await w.admin.call("POST", `${BASE}/promote`, { confirm: "PROMOTE n-2" })).status).toBe(422);
    expect(calls).toHaveLength(0);
  });
});

describe("admin cluster proxy: join tokens and audit", () => {
  it("join-token response is returned with no-store and the audit row omits the token", async () => {
    const { w, answers } = await setup();
    answers.set("POST /v1/cluster/join-tokens", { status: 200, body: { token: TOKEN, expires_at: 1_900_000_000 } });
    const res = await w.admin.call("POST", `${BASE}/join-tokens`, { role: "replica", ttl_secs: 900 });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ token: TOKEN, expires_at: 1_900_000_000 });

    const rows = await w.app.deps.storage.db.all<{ action: string; data: string }>("SELECT action, data FROM audit WHERE action = 'cluster.token.issue'");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.data).not.toContain(TOKEN);
    expect(rows[0]?.data).toContain("replica");
  });

  it("no mutation leaves the join token or its secret in the audit log", async () => {
    const { w, answers } = await setup();
    answers.set("POST /v1/cluster/join-tokens", { status: 200, body: { token: TOKEN, expires_at: 1_900_000_000 } });
    await w.admin.call("POST", `${BASE}/join-tokens`, { role: "voter" });
    await w.admin.call("POST", `${BASE}/join`, { token: TOKEN, advertise_addr: "10.0.0.2:7946" });
    const audit = JSON.stringify(await w.app.deps.storage.db.all("SELECT * FROM audit"));
    expect(audit).not.toContain(TOKEN);
    expect(audit).not.toContain(TOKEN.slice(6));
  });
});
