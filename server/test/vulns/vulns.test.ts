import { describe, expect, it } from "vitest";
import { createApp, errOf, world, type World } from "../apps/helpers.ts";
import { FakeRtCtl } from "../fakes/rtctl.ts";
import type { Dep } from "../../src/vulns/deps.ts";

const BASE = "/api/orgs/acme/projects/default/apps/hello";

const SEV: Record<string, string> = { "pkg-low": "LOW", "pkg-med": "MODERATE", "pkg-high": "HIGH" };
const dep = (name: string, direct = true): Dep => ({ name, version: "1.0.0", ecosystem: "npm", direct, parents: [] });

/** A runtime that serves dependencies and records the public block, and an OSV that flags the pkg-* packages. */
async function setup() {
  const fake = new FakeRtCtl();
  const state = { deps: [] as Dep[], block: null as Record<string, unknown> | null, blockCalls: [] as string[], osvCalls: 0 };
  const orig = fake.tenant.bind(fake);
  fake.tenant = async (key, req) => {
    if (/\/versions\/\d+\/dependencies$/.test(req.path)) return { status: 200, headers: {}, body: { items: state.deps } };
    if (req.path.endsWith("/public-block")) {
      state.blockCalls.push(req.method);
      if (req.method === "PUT") {
        state.block = req.body as Record<string, unknown>;
        return { status: 200, headers: {}, body: state.block };
      }
      state.block = null;
      return { status: 204, headers: {}, body: null };
    }
    return orig(key, req);
  };
  const w: World = await world({ fake });
  w.app.deps.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (url === "https://api.osv.dev/v1/querybatch") {
      state.osvCalls++;
      const q = JSON.parse(String(init.body)) as { queries: { package: { name: string } }[] };
      return Response.json({ results: q.queries.map((x) => (x.package.name in SEV ? { vulns: [{ id: `GHSA-${x.package.name}`, modified: "2026-01-01T00:00:00Z" }] } : {})) });
    }
    const m = /^https:\/\/api\.osv\.dev\/v1\/vulns\/(GHSA-(.+))$/.exec(url);
    if (m) {
      return Response.json({
        id: m[1], aliases: [`CVE-${m[2]}`], summary: `bad ${m[2]}`, database_specific: { severity: SEV[m[2] ?? ""] },
        affected: [{ package: { name: m[2], ecosystem: "npm" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "1.0.1" }] }] }],
      });
    }
    return new Response("unexpected " + url, { status: 500 });
  }) as typeof fetch;
  await createApp(w.admin);
  return { w, state };
}

const policy = (w: World, lock_enabled: boolean, level: string) => w.admin.call("PUT", `${BASE}/vuln-policy`, { lock_enabled, level });
async function scan(w: World, state: { deps: Dep[] }, names: string[]) {
  state.deps = names.map((n) => dep(n));
  const res = await w.admin.call("POST", `${BASE}/dependencies/scan`);
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as { items: { name: string; findings: { id: string; severity: string; acknowledged: unknown }[] }[] };
}

describe("vulnerability lock", () => {
  it.each([
    ["pkg-low", "low", "low", true],
    ["pkg-low", "medium", "low", false],
    ["pkg-med", "medium", "medium", true],
    ["pkg-med", "high", "medium", false],
    ["pkg-high", "high", "high", true],
    ["pkg-high", "low", "high", true],
  ])("%s with lock level %s blocks=%s", async (pkg, level, blockLevel, blocks) => {
    const { w, state } = await setup();
    expect((await policy(w, true, level)).status).toBe(200);
    const out = await scan(w, state, [pkg, "clean"]);
    expect(out.items.find((i) => i.name === pkg)?.findings.map((f) => f.id)).toEqual([`GHSA-${pkg}`]);
    if (blocks) {
      expect(state.block).toMatchObject({ level: blockLevel });
      expect(String(state.block?.reason)).toContain(`GHSA-${pkg}`);
    } else {
      expect(state.block).toBeNull();
    }
  });

  it("ack lifts the block and unack puts it back", async () => {
    const { w, state } = await setup();
    await policy(w, true, "medium");
    await scan(w, state, ["pkg-high"]);
    expect(state.block).not.toBeNull();

    const ack = await w.admin.call("POST", `${BASE}/vulns/GHSA-pkg-high/ack`, {});
    expect(ack.status, await ack.clone().text()).toBe(200);
    expect(state.block).toBeNull();
    const view = (await (await w.admin.call("GET", `${BASE}/dependencies`)).json()) as { items: { findings: { acknowledged: { by: string } | null }[] }[] };
    expect(view.items[0]?.findings[0]?.acknowledged?.by).toBeTruthy();

    expect((await w.admin.call("DELETE", `${BASE}/vulns/GHSA-pkg-high/ack`)).status).toBe(204);
    expect(state.block).toMatchObject({ level: "high" });
  });

  it("an expired ack no longer lifts the block", async () => {
    const { w, state } = await setup();
    await policy(w, true, "high");
    await scan(w, state, ["pkg-high"]);
    const until = w.app.deps.now() + 60_000;
    expect((await w.admin.call("POST", `${BASE}/vulns/GHSA-pkg-high/ack`, { until })).status).toBe(200);
    expect(state.block).toBeNull();
    w.app.tick(120_000);
    expect((await w.admin.call("POST", `${BASE}/dependencies/scan`)).status).toBe(200);
    expect(state.block).not.toBeNull();
  });

  it("acking an unknown finding is a 404", async () => {
    const { w, state } = await setup();
    await scan(w, state, ["clean"]);
    expect((await w.admin.call("POST", `${BASE}/vulns/GHSA-nope/ack`, {})).status).toBe(404);
  });

  it("a disabled policy never blocks, and switching it off lifts a block", async () => {
    const { w, state } = await setup();
    await policy(w, false, "low");
    await scan(w, state, ["pkg-high", "pkg-low"]);
    expect(state.block).toBeNull();
    expect(state.blockCalls).toEqual([]);

    await policy(w, true, "low");
    expect(state.block).not.toBeNull();
    await policy(w, false, "low");
    expect(state.block).toBeNull();
  });

  it("the instance default policy applies until the App sets its own", async () => {
    const { w, state } = await setup();
    await w.app.deps.storage.db.run("INSERT INTO settings (key, value) VALUES (?, ?)", ["security.auto_lock_default", JSON.stringify({ enabled: true, level: "high" })]);
    await scan(w, state, ["pkg-high"]);
    expect(state.block).not.toBeNull();
    expect(await (await w.admin.call("GET", `${BASE}/vuln-policy`)).json()).toEqual({ lock_enabled: true, level: "high" });
  });

  it("with scanning switched off nothing is fetched and nothing blocks", async () => {
    const { w, state } = await setup();
    await policy(w, true, "low");
    await w.app.deps.storage.db.run("INSERT INTO settings (key, value) VALUES (?, ?)", ["security.vuln_scan_enabled", "false"]);
    state.deps = [dep("pkg-high")];
    const res = await w.admin.call("GET", `${BASE}/dependencies`);
    expect(res.status).toBe(200);
    expect(state.osvCalls).toBe(0);
    expect(state.block).toBeNull();
  });

  it("another org or project sees 404", async () => {
    const { w, state } = await setup();
    await scan(w, state, ["pkg-low"]);
    await w.addOrg("other");
    for (const path of ["/api/orgs/other/projects/default/apps/hello", "/api/orgs/acme/projects/elsewhere/apps/hello"]) {
      for (const [method, tail] of [["GET", "/dependencies"], ["POST", "/dependencies/scan"], ["GET", "/vuln-policy"]] as const) {
        const res = await w.admin.call(method, path + tail);
        expect(res.status, `${method} ${path}${tail}`).toBe(404);
        expect((await errOf(res)).code).toBe("not_found");
      }
      expect((await w.admin.call("PUT", `${path}/vuln-policy`, { lock_enabled: true, level: "low" })).status).toBe(404);
      expect((await w.admin.call("POST", `${path}/vulns/GHSA-pkg-low/ack`, {})).status).toBe(404);
    }
    expect(state.block).toBeNull();
  });
});
