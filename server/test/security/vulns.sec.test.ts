import { describe, expect, it } from "vitest";
import { createApp, errOf, world, type World } from "../apps/helpers.ts";
import { FakeRtCtl } from "../fakes/rtctl.ts";
import type { Dep } from "../../src/vulns/deps.ts";

// Hostile-input and authorization coverage for the component scan, acks and lock. Real DB, real HTTP routes,
// fake runtime; OSV is faked unless RTWEB_NET_TESTS=1 (then one test hits the real api.osv.dev).

const BASE = "/api/orgs/acme/projects/default/apps/hello";
const OSV_BATCH = "https://api.osv.dev/v1/querybatch";
const HOUR = 3_600_000;

type Body = Record<string, unknown>;
const dep = (name: string, version = "1.0.0", direct = true): Dep => ({ name, version, ecosystem: "npm", direct, parents: [] });
/** A vulnerability body for `pkg`; its OSV id is `GHSA-<pkg>`. `severity` undefined omits database_specific. */
const vuln = (pkg: string, severity?: unknown, extra: Body = {}): Body => ({
  summary: `issue in ${pkg}`,
  aliases: [`CVE-9999-${pkg}`],
  database_specific: severity === undefined ? undefined : { severity },
  affected: [{ package: { name: pkg, ecosystem: "npm" }, ranges: [{ type: "SEMVER", events: [{ introduced: "0" }, { fixed: "9.9.9" }] }] }],
  ...extra,
});

interface State {
  deps: Dep[];
  block: Body | null;
  blockCalls: string[];
  depCalls: number;
  osvCalls: number;
  /** pkg name -> OSV vuln body (without id). */
  vulns: Map<string, Body>;
  batch: (init: RequestInit) => Response | Promise<Response>;
  detail: (id: string, init: RequestInit) => Response | Promise<Response>;
}

/** Runtime fake serving dependencies and recording the public block; OSV faked from `state` unless `real`. */
async function setup(opts: { real?: boolean } = {}) {
  const fake = new FakeRtCtl();
  const state: State = {
    deps: [],
    block: null,
    blockCalls: [],
    depCalls: 0,
    osvCalls: 0,
    vulns: new Map(),
    batch: (init) => {
      const q = JSON.parse(String(init.body)) as { queries: { package: { name: string } }[] };
      return Response.json({ results: q.queries.map((x) => (state.vulns.has(x.package.name) ? { vulns: [{ id: `GHSA-${x.package.name}` }] } : {})) });
    },
    detail: (id) => {
      const body = state.vulns.get(id.replace(/^GHSA-/, ""));
      return body ? Response.json({ id, ...body }) : new Response("missing", { status: 404 });
    },
  };
  const orig = fake.tenant.bind(fake);
  fake.tenant = async (key, req) => {
    if (/\/versions\/\d+\/dependencies$/.test(req.path)) {
      state.depCalls++;
      return { status: 200, headers: {}, body: { items: state.deps } };
    }
    if (req.path.endsWith("/public-block")) {
      state.blockCalls.push(req.method);
      if (req.method === "PUT") {
        state.block = req.body as Body;
        return { status: 200, headers: {}, body: state.block };
      }
      state.block = null;
      return { status: 204, headers: {}, body: null };
    }
    return orig(key, req);
  };
  const w: World = await world({ fake });
  if (!opts.real) {
    w.app.deps.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url === OSV_BATCH) {
        state.osvCalls++;
        return state.batch(init);
      }
      const m = /^https:\/\/api\.osv\.dev\/v1\/vulns\/(.+)$/.exec(url);
      if (m) return state.detail(decodeURIComponent(m[1] ?? ""), init);
      return new Response("unexpected " + url, { status: 500 });
    }) as typeof fetch;
  } else {
    w.app.deps.fetch = globalThis.fetch;
  }
  await createApp(w.admin);
  return { w, state };
}

const putPolicy = (w: World, lock_enabled: boolean, level: string) => w.admin.call("PUT", `${BASE}/vuln-policy`, { lock_enabled, level });
const setSetting = (w: World, key: string, value: string) =>
  w.app.deps.storage.db.run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value]);

/** Makes the runtime report `deps` and runs a rescan; asserts 200. */
async function scanDeps(w: World, state: State, deps: Dep[]) {
  state.deps = deps;
  const res = await w.admin.call("POST", `${BASE}/dependencies/scan`);
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as { items: { name: string; findings: { id: string; severity: string; acknowledged: { until: number | null } | null }[] }[] };
}

/** A hostile OSV answer must not lock the App and must not crash the server: a handled 5xx, no block, server still serves. */
async function expectScanFailsSafely(w: World, state: State) {
  const res = await w.admin.call("POST", `${BASE}/dependencies/scan`);
  expect(res.status).toBeGreaterThanOrEqual(500);
  expect(res.status).toBeLessThan(600);
  expect(state.block).toBeNull();
  expect((await w.admin.call("GET", `${BASE}/dependencies`)).status).toBe(200);
}

describe("vuln scan authorization", () => {
  it("a member with viewer on the project can read but not scan, ack or change policy", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.vulns.set("pkg-high", vuln("pkg-high", "HIGH"));
    await scanDeps(w, state, [dep("pkg-high")]);
    expect(state.block).not.toBeNull();
    const before = state.block;
    const viewer = await w.user("viewer@acme.test", "member", { default: "viewer" });

    expect((await viewer.call("GET", `${BASE}/dependencies`)).status).toBe(200);
    expect((await viewer.call("GET", `${BASE}/vuln-policy`)).status).toBe(200);
    for (const [method, path, body] of [
      ["POST", `${BASE}/dependencies/scan`, undefined],
      ["POST", `${BASE}/vulns/GHSA-pkg-high/ack`, {}],
      ["DELETE", `${BASE}/vulns/GHSA-pkg-high/ack`, undefined],
      ["PUT", `${BASE}/vuln-policy`, { lock_enabled: false, level: "low" }],
    ] as const) {
      const res = await viewer.call(method, path, body);
      expect([403, 404], `${method} ${path}`).toContain(res.status);
    }
    expect(state.block).toBe(before);
    expect(await (await w.admin.call("GET", `${BASE}/vuln-policy`)).json()).toMatchObject({ lock_enabled: true, level: "low" });
  });

  it("a member with no grant on the project gets no access at all", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.vulns.set("pkg-high", vuln("pkg-high", "HIGH"));
    await scanDeps(w, state, [dep("pkg-high")]);
    const outsider = await w.user("nogrant@acme.test", "member");
    for (const [method, path, body] of [
      ["GET", `${BASE}/dependencies`, undefined],
      ["POST", `${BASE}/dependencies/scan`, undefined],
      ["POST", `${BASE}/vulns/GHSA-pkg-high/ack`, {}],
      ["PUT", `${BASE}/vuln-policy`, { lock_enabled: false, level: "low" }],
    ] as const) {
      const res = await outsider.call(method, path, body);
      expect([403, 404], `${method} ${path}`).toContain(res.status);
    }
    expect(state.block).not.toBeNull();
  });

  it("a member with developer on the project can ack, and the ack lifts the block", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.vulns.set("pkg-high", vuln("pkg-high", "HIGH"));
    await scanDeps(w, state, [dep("pkg-high")]);
    const dev = await w.user("dev@acme.test", "member", { default: "developer" });
    expect((await dev.call("POST", `${BASE}/vulns/GHSA-pkg-high/ack`, {})).status).toBe(200);
    expect(state.block).toBeNull();
  });

  it("a finding seen through another project's URL is 404 even for a real finding id", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.vulns.set("pkg-high", vuln("pkg-high", "HIGH"));
    await scanDeps(w, state, [dep("pkg-high")]);
    const res = await w.admin.call("POST", "/api/orgs/acme/projects/elsewhere/apps/hello/vulns/GHSA-pkg-high/ack", {});
    expect(res.status).toBe(404);
    expect(state.block).not.toBeNull();
  });
});

describe("ack validation", () => {
  it.each([
    ["in the past", () => 1_700_000_000_000 - 1000],
    ["exactly now", () => 1_700_000_000_000],
    ["an unparseable string", () => "not-a-date"],
    ["an impossible date string", () => "2026-13-99T00:00:00Z"],
    ["a boolean", () => true],
    ["an object", () => ({ at: 1 })],
  ])("until %s is rejected with 422", async (_label, value) => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.vulns.set("pkg-high", vuln("pkg-high", "HIGH"));
    await scanDeps(w, state, [dep("pkg-high")]);
    const res = await w.admin.call("POST", `${BASE}/vulns/GHSA-pkg-high/ack`, { until: value() });
    expect(res.status).toBe(422);
    expect(state.block).not.toBeNull();
  });

  it("an until far beyond any representable date is rejected", async () => {
    // BUG candidate: src/routes/vulns.ts:47 only checks Number.isFinite and the future; no upper bound.
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.vulns.set("pkg-high", vuln("pkg-high", "HIGH"));
    await scanDeps(w, state, [dep("pkg-high")]);
    const res = await w.admin.call("POST", `${BASE}/vulns/GHSA-pkg-high/ack`, { until: 1e20 });
    expect(res.status).toBe(422);
    expect(state.block).not.toBeNull();
  });

  it("acking an osv id that is not in the snapshot is 404 and writes nothing", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.vulns.set("pkg-high", vuln("pkg-high", "HIGH"));
    await scanDeps(w, state, [dep("pkg-high")]);
    const res = await w.admin.call("POST", `${BASE}/vulns/GHSA-other/ack`, {});
    expect(res.status).toBe(404);
    expect((await errOf(res)).code).toBe("not_found");
    expect(state.block).not.toBeNull();
  });

  it("acking before any scan is 404", async () => {
    const { w } = await setup();
    expect((await w.admin.call("POST", `${BASE}/vulns/GHSA-pkg-high/ack`, {})).status).toBe(404);
  });

  it("an ack with no body is a permanent ack", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.vulns.set("pkg-high", vuln("pkg-high", "HIGH"));
    await scanDeps(w, state, [dep("pkg-high")]);
    const res = await w.admin.call("POST", `${BASE}/vulns/GHSA-pkg-high/ack`);
    expect(res.status).toBe(200);
    const view = (await res.json()) as { items: { findings: { acknowledged: { until: number | null } | null }[] }[] };
    expect(view.items[0]?.findings[0]?.acknowledged).toMatchObject({ until: null });
    expect(state.block).toBeNull();
  });
});

describe("ack expiry", () => {
  it("an expired ack is ignored by reads and re-blocks on the next evaluation, not before", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "high");
    state.vulns.set("pkg-high", vuln("pkg-high", "HIGH"));
    await scanDeps(w, state, [dep("pkg-high")]);
    const until = w.app.deps.now() + 60_000;
    expect((await w.admin.call("POST", `${BASE}/vulns/GHSA-pkg-high/ack`, { until })).status).toBe(200);
    expect(state.block).toBeNull();

    w.app.tick(120_000);
    const view = (await (await w.admin.call("GET", `${BASE}/dependencies`)).json()) as { items: { findings: { acknowledged: unknown }[] }[] };
    expect(view.items[0]?.findings[0]?.acknowledged).toBeNull();
    expect(state.block).toBeNull();
    const blockCallsBefore = state.blockCalls.length;

    expect((await w.admin.call("POST", `${BASE}/dependencies/scan`)).status).toBe(200);
    expect(state.block).toMatchObject({ level: "high" });
    expect(state.blockCalls.length).toBeGreaterThan(blockCallsBefore);
  });
});

describe("lock level matrix", () => {
  it.each([
    ["LOW", "low", true, "low"],
    ["LOW", "medium", false, undefined],
    ["LOW", "high", false, undefined],
    ["MODERATE", "low", true, "medium"],
    ["MODERATE", "medium", true, "medium"],
    ["MODERATE", "high", false, undefined],
    ["HIGH", "low", true, "high"],
    ["HIGH", "medium", true, "high"],
    ["HIGH", "high", true, "high"],
    ["CRITICAL", "low", true, "high"],
    ["CRITICAL", "medium", true, "high"],
    ["CRITICAL", "high", true, "high"],
  ])("severity %s under lock level %s blocks=%s (block level %s)", async (sev, level, blocks, blockLevel) => {
    const { w, state } = await setup();
    await putPolicy(w, true, level);
    state.vulns.set("pkg-x", vuln("pkg-x", sev));
    const out = await scanDeps(w, state, [dep("pkg-x")]);
    expect(out.items[0]?.findings.map((f) => f.id)).toEqual(["GHSA-pkg-x"]);
    if (blocks) {
      expect(state.block).toMatchObject({ level: blockLevel });
      expect(String(state.block?.reason)).toContain("GHSA-pkg-x");
    } else {
      expect(state.block).toBeNull();
    }
  });

  it("a disabled lock never blocks, whatever the severity", async () => {
    const { w, state } = await setup();
    await putPolicy(w, false, "low");
    state.vulns.set("pkg-x", vuln("pkg-x", "CRITICAL"));
    await scanDeps(w, state, [dep("pkg-x")]);
    expect(state.block).toBeNull();
    expect(state.blockCalls).toEqual([]);
  });

  it("only unacknowledged findings count: one acked high among open lows still lifts a high block only when no open finding remains at the level", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "high");
    state.vulns.set("pkg-a", vuln("pkg-a", "HIGH"));
    state.vulns.set("pkg-b", vuln("pkg-b", "HIGH"));
    await scanDeps(w, state, [dep("pkg-a"), dep("pkg-b")]);
    expect(String(state.block?.reason)).toContain("GHSA-pkg-a");
    expect(String(state.block?.reason)).toContain("GHSA-pkg-b");
    await w.admin.call("POST", `${BASE}/vulns/GHSA-pkg-a/ack`, {});
    expect(state.block).not.toBeNull();
    expect(String(state.block?.reason)).not.toContain("GHSA-pkg-a");
    await w.admin.call("POST", `${BASE}/vulns/GHSA-pkg-b/ack`, {});
    expect(state.block).toBeNull();
  });
});

describe("scan switched off", () => {
  it("turning scanning off lifts an existing block and the scan endpoint fetches nothing", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "high");
    state.vulns.set("pkg-high", vuln("pkg-high", "HIGH"));
    await scanDeps(w, state, [dep("pkg-high")]);
    expect(state.block).not.toBeNull();

    await setSetting(w, "security.vuln_scan_enabled", "false");
    state.osvCalls = 0;
    state.depCalls = 0;
    const res = await w.admin.call("POST", `${BASE}/dependencies/scan`);
    expect(res.status).toBe(200);
    expect(state.block).toBeNull();
    expect(state.blockCalls.at(-1)).toBe("DELETE");
    expect(state.osvCalls).toBe(0);
    expect(state.depCalls).toBe(0);
  });

  it("with scanning off from the start, a fresh App is never fetched and never blocked", async () => {
    const { w, state } = await setup();
    await setSetting(w, "security.vuln_scan_enabled", "false");
    await putPolicy(w, true, "low");
    state.vulns.set("pkg-high", vuln("pkg-high", "CRITICAL"));
    state.deps = [dep("pkg-high")];
    expect((await w.admin.call("GET", `${BASE}/dependencies`)).status).toBe(200);
    expect((await w.admin.call("POST", `${BASE}/dependencies/scan`)).status).toBe(200);
    expect(state.osvCalls).toBe(0);
    expect(state.depCalls).toBe(0);
    expect(state.block).toBeNull();
  });
});

describe("GET dependencies is side-effect free", () => {
  it("reads neither call the runtime, OSV nor the public block, even with a stale or blocking snapshot", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "high");
    state.vulns.set("pkg-high", vuln("pkg-high", "HIGH"));
    await scanDeps(w, state, [dep("pkg-high")]);
    const block = state.block;
    state.osvCalls = 0;
    state.depCalls = 0;
    state.blockCalls.length = 0;
    state.vulns.clear();
    for (let i = 0; i < 2; i++) {
      const res = await w.admin.call("GET", `${BASE}/dependencies`);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { items: unknown[] }).items).toHaveLength(1);
    }
    expect(state.osvCalls).toBe(0);
    expect(state.depCalls).toBe(0);
    expect(state.blockCalls).toEqual([]);
    expect(state.block).toBe(block);
  });

  it("a read before any scan returns an empty, unscanned view", async () => {
    const { w, state } = await setup();
    const view = (await (await w.admin.call("GET", `${BASE}/dependencies`)).json()) as { scanned_at: unknown; items: unknown[] };
    expect(view).toMatchObject({ scanned_at: null, items: [] });
    expect(state.osvCalls).toBe(0);
    expect(state.depCalls).toBe(0);
    expect(state.blockCalls).toEqual([]);
  });
});

describe("malicious or broken OSV answers", () => {
  it("a non-JSON batch answer fails the scan safely", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.batch = () => new Response("<html>gateway</html>", { status: 200 });
    state.deps = [dep("pkg-x")];
    await expectScanFailsSafely(w, state);
  });

  it("a 50MB batch answer is capped and fails the scan safely", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.batch = () => {
      const chunk = new Uint8Array(1 << 20).fill(0x20);
      let sent = 0;
      return new Response(
        new ReadableStream<Uint8Array>({
          pull(c) {
            if (sent++ >= 50) return c.close();
            c.enqueue(chunk);
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    state.deps = [dep("pkg-x")];
    await expectScanFailsSafely(w, state);
  });

  it.each([
    ["results is a string", () => Response.json({ results: "x" })],
    ["results is empty for one query", () => Response.json({ results: [] })],
    ["results is missing", () => Response.json({})],
    ["vulns is not an array", () => Response.json({ results: [{ vulns: "GHSA-x" }] })],
    ["batch http 500", () => new Response("boom", { status: 500 })],
    ["batch http 429", () => new Response("slow down", { status: 429 })],
  ])("%s fails the scan safely", async (_label, answer) => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.batch = answer;
    state.deps = [dep("pkg-x")];
    await expectScanFailsSafely(w, state);
  });

  it("a vuln detail that is not JSON fails the scan safely", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.vulns.set("pkg-x", vuln("pkg-x", "HIGH"));
    state.detail = () => new Response("<<garbage", { status: 200 });
    state.deps = [dep("pkg-x")];
    await expectScanFailsSafely(w, state);
  });

  it("a vuln detail above the size cap fails the scan safely", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.vulns.set("pkg-x", vuln("pkg-x", "HIGH"));
    state.detail = () => Response.json({ id: "GHSA-pkg-x", summary: "x".repeat(3_000_000) });
    state.deps = [dep("pkg-x")];
    await expectScanFailsSafely(w, state);
  });

  it("a hung OSV call times out and fails the scan safely", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.batch = (init) => new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new Error("aborted"))));
    state.deps = [dep("pkg-x")];
    await expectScanFailsSafely(w, state);
  }, 20_000);

  it("a batch entry with a non-string vuln id is ignored, not a finding", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.batch = () => Response.json({ results: [{ vulns: [{ id: 42 }, null, {}] }] });
    state.deps = [dep("pkg-x")];
    const out = await scanDeps(w, state, [dep("pkg-x")]);
    expect(out.items[0]?.findings).toEqual([]);
    expect(state.block).toBeNull();
  });

  it("a lowercase 'critical' severity is recognised and blocks at high", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "high");
    state.vulns.set("pkg-x", vuln("pkg-x", "critical"));
    await scanDeps(w, state, [dep("pkg-x")]);
    expect(state.block).toMatchObject({ level: "high" });
  });

  it("a severity string with trailing whitespace is still CRITICAL and blocks at high", async () => {
    // BUG: src/vulns/osv.ts:92 uppercases without trimming; 'CRITICAL ' falls through to the CVSS
    // fallback and becomes medium, so a high lock does not block a critical finding.
    const { w, state } = await setup();
    await putPolicy(w, true, "high");
    state.vulns.set("pkg-x", vuln("pkg-x", "CRITICAL "));
    await scanDeps(w, state, [dep("pkg-x")]);
    expect(state.block).toMatchObject({ level: "high" });
  });

  it("an unrecognised or non-string severity counts as medium, not harmless", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "high");
    state.vulns.set("pkg-x", vuln("pkg-x", 42));
    await scanDeps(w, state, [dep("pkg-x")]);
    expect(state.block).toBeNull();
    await putPolicy(w, true, "medium");
    expect(state.block).toMatchObject({ level: "medium" });
  });

  it("a garbage CVSS vector falls back to medium", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "medium");
    state.vulns.set("pkg-x", vuln("pkg-x", undefined, { severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:??/zzz" }] }));
    await scanDeps(w, state, [dep("pkg-x")]);
    expect(state.block).toMatchObject({ level: "medium" });
  });

  it("a valid CVSS 3.1 vector of 9.8 without database_specific is critical", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "high");
    state.vulns.set("pkg-x", vuln("pkg-x", undefined, { severity: [{ type: "CVSS_V3", score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H" }] }));
    await scanDeps(w, state, [dep("pkg-x")]);
    expect(state.block).toMatchObject({ level: "high" });
  });

  it("a non-numeric CVSS score is ignored and falls back to medium", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "high");
    state.vulns.set("pkg-x", vuln("pkg-x", undefined, { severity: [{ type: "CVSS_V3", score: 9.8 }] }));
    await scanDeps(w, state, [dep("pkg-x")]);
    expect(state.block).toBeNull();
  });

  it("a huge summary and alias list are capped in the stored finding", async () => {
    const { w, state } = await setup();
    await putPolicy(w, true, "low");
    state.vulns.set("pkg-x", vuln("pkg-x", "LOW", { summary: "s".repeat(50_000), aliases: Array.from({ length: 500 }, (_, i) => `CVE-${i}`) }));
    const out = await scanDeps(w, state, [dep("pkg-x")]);
    const f = out.items[0]?.findings[0] as unknown as { summary: string; aliases: string[] };
    expect(f.summary.length).toBeLessThanOrEqual(300);
    expect(f.aliases.length).toBeLessThanOrEqual(10);
  });
});

const REAL = process.env.RTWEB_NET_TESTS === "1";
describe.skipIf(!REAL)("local old vulnerable dependency against the real OSV api", () => {
  it("lodash@4.17.20 is flagged with GHSA-35jh-r3h4-6jhm / CVE-2021-23337 and blocks a high lock", async () => {
    const { w, state } = await setup({ real: true });
    await putPolicy(w, true, "high");
    const out = await scanDeps(w, state, [dep("lodash", "4.17.20")]);
    const ids = out.items.flatMap((i) => i.findings.map((f) => f.id));
    expect(ids).toContain("GHSA-35jh-r3h4-6jhm");
    const detail = (await (await w.admin.call("GET", `${BASE}/dependencies`)).json()) as {
      items: { findings: { id: string; aliases: string[] }[] }[];
    };
    expect(detail.items.flatMap((i) => i.findings).find((f) => f.id === "GHSA-35jh-r3h4-6jhm")?.aliases).toContain("CVE-2021-23337");
    expect(state.block).toMatchObject({ level: "high" });
    expect(String(state.block?.reason)).toContain("GHSA-35jh-r3h4-6jhm");
  }, 60_000);
});
