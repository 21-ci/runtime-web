// Telegram hooks fired by the background and request paths: vulnerability scans (lock changes, new high/critical
// findings), update notices, and the load monitor's memory alert. Telegram's fetch is faked and records each message.

import { describe, expect, it } from "vitest";
import { createApp, world, type World } from "../apps/helpers.ts";
import { FakeRtCtl } from "../fakes/rtctl.ts";
import { testApp } from "../harness.ts";
import { addUser, signIn } from "../auth/helpers.ts";
import { ensureMigrated } from "../../src/db/migrate.ts";
import { runJobs } from "../../src/jobs/runner.ts";
import { LOAD_MONITOR_JOB } from "../../src/notify/telegram.ts";
import { UPDATE_CHECK_JOB } from "../../src/updates/updates.ts";
import type { Dep } from "../../src/vulns/deps.ts";

const BOT = "123456789:AAEhBP0av28nHKB-abcdefghijklmnopqrst";
const CHAT = "-100123";
const SEND_PREFIX = `https://api.telegram.org/bot${BOT}/sendMessage`;
const TG_HOST = "https://api.telegram.org/";
const VULN_BASE = "/api/orgs/acme/projects/default/apps/hello";

const configure = (c: { call: World["admin"]["call"] }, extra: Record<string, unknown> = {}) =>
  c.call("PUT", "/api/admin/telegram", { bot_token: BOT, chat_id: CHAT, ...extra });

/** Records every Telegram message; the answer is always ok. */
function telegramSink() {
  const texts: string[] = [];
  const handle = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response | null> => {
    const url = String(input);
    if (!url.startsWith(TG_HOST)) return null;
    expect(url).toBe(SEND_PREFIX);
    const payload = JSON.parse(String(init?.body)) as { text: string };
    texts.push(payload.text);
    return Response.json({ ok: true });
  };
  return { texts, handle };
}

// ---- vulnerability scan ----

const SEV: Record<string, string> = { "pkg-low": "LOW", "pkg-high": "HIGH", "pkg-high2": "HIGH" };
const dep = (name: string): Dep => ({ name, version: "1.0.0", ecosystem: "npm", direct: true, parents: [] });

async function vulnSetup() {
  const fake = new FakeRtCtl();
  const state = { deps: [] as Dep[], block: null as Record<string, unknown> | null };
  const orig = fake.tenant.bind(fake);
  fake.tenant = async (key, req) => {
    if (/\/versions\/\d+\/dependencies$/.test(req.path)) return { status: 200, headers: {}, body: { items: state.deps } };
    if (req.path.endsWith("/public-block")) {
      if (req.method === "PUT") {
        state.block = req.body as Record<string, unknown>;
        return { status: 200, headers: {}, body: state.block };
      }
      state.block = null;
      return { status: 204, headers: {}, body: null };
    }
    return orig(key, req);
  };
  const w = await world({ fake });
  const sink = telegramSink();
  w.app.deps.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const tg = await sink.handle(input, init);
    if (tg) return tg;
    const url = String(input);
    if (url === "https://api.osv.dev/v1/querybatch") {
      const q = JSON.parse(String(init?.body)) as { queries: { package: { name: string } }[] };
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
  await configure(w.admin);
  return { w, state, texts: sink.texts };
}

async function rescan(w: World, state: { deps: Dep[] }, names: string[]) {
  state.deps = names.map(dep);
  const res = await w.admin.call("POST", `${VULN_BASE}/dependencies/scan`);
  expect(res.status, await res.clone().text()).toBe(200);
}

describe("vulnerability scan hooks", () => {
  it("notifies a lock once, new high/critical findings once, and the unlock once", async () => {
    const { w, state, texts } = await vulnSetup();
    expect((await w.admin.call("PUT", `${VULN_BASE}/vuln-policy`, { lock_enabled: true, level: "medium" })).status).toBe(200);

    await rescan(w, state, ["pkg-high", "pkg-low"]);
    const locks = texts.filter((t) => t.startsWith("🔒"));
    const fresh = texts.filter((t) => t.startsWith("⚠️"));
    expect(locks).toHaveLength(1);
    expect(fresh).toHaveLength(1);
    expect(fresh[0]).toContain("GHSA-pkg-high");
    expect(fresh[0]).not.toContain("GHSA-pkg-low");
    expect(state.block).not.toBeNull();

    // Same versions again: the lock is unchanged and the finding is known, so nothing new is sent.
    await rescan(w, state, ["pkg-high", "pkg-low"]);
    expect(texts).toHaveLength(2);

    // A second high finding is announced alone; the first one is not repeated.
    await rescan(w, state, ["pkg-high", "pkg-high2", "pkg-low"]);
    const after = texts.slice(2);
    expect(after).toHaveLength(1);
    expect(after[0]).toContain("GHSA-pkg-high2");
    expect(after[0]).not.toContain("GHSA-pkg-high,");
    expect(after[0]).not.toContain("GHSA-pkg-high ");

    // Acknowledging lifts the lock: one unlock message, however many scans follow.
    expect((await w.admin.call("POST", `${VULN_BASE}/vulns/GHSA-pkg-high2/ack`, {})).status).toBe(200);
    expect((await w.admin.call("POST", `${VULN_BASE}/vulns/GHSA-pkg-high/ack`, {})).status).toBe(200);
    await rescan(w, state, ["pkg-high", "pkg-high2", "pkg-low"]);
    await rescan(w, state, ["pkg-high", "pkg-high2", "pkg-low"]);
    expect(texts.filter((t) => t.startsWith("🔓"))).toHaveLength(1);
  });

  it("sends nothing for low-severity findings", async () => {
    const { w, state, texts } = await vulnSetup();
    await rescan(w, state, ["pkg-low"]);
    expect(texts.filter((t) => t.startsWith("⚠️"))).toHaveLength(0);
  });
});

// ---- update notices ----

const ADVISORIES = [
  { ghsa_id: "GHSA-aaaa-bbbb-cccc", state: "published", severity: "high", summary: "Hit", description: "bad", vulnerabilities: [{ vulnerable_version_range: ">= 1.0.0, < 1.2.0", patched_versions: "1.2.0" }] },
];

async function updatesSetup() {
  const sink = telegramSink();
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const tg = await sink.handle(input, init);
    if (tg) return tg;
    const url = String(input);
    if (url.includes("/security-advisories")) return Response.json(url.includes("runtime-web") ? ADVISORIES : []);
    return Response.json([{ tag_name: url.includes("runtime-web") ? "v1.5.0" : "v0.0.1", draft: false, prerelease: false }]);
  }) as typeof fetch;
  const app = testApp({ fetch: f, version: "1.1.0" });
  await ensureMigrated(app.deps.storage.db);
  await addUser(app, "root@x.test", { admin: true });
  const admin = await signIn(app, "root@x.test");
  expect((await configure(admin)).status).toBe(200);
  return { app, texts: sink.texts };
}

describe("update notice hooks", () => {
  it("announces each release and advisory once across repeated checks", async () => {
    const { app, texts } = await updatesSetup();
    await runJobs(app.deps, [UPDATE_CHECK_JOB]);
    expect(texts).toHaveLength(2);
    expect(texts.some((t) => t.includes("Runtime Web 1.5.0 is available"))).toBe(true);
    expect(texts.some((t) => t.includes("GHSA-aaaa-bbbb-cccc"))).toBe(true);

    // Past the six-hour window the release list and advisories are fetched again; the same notices are not re-sent.
    app.tick(7 * 3_600_000);
    await runJobs(app.deps, [UPDATE_CHECK_JOB]);
    expect(texts).toHaveLength(2);
  });
});

// ---- load monitor memory alert ----

const BUDGET = 1_000_000_000;
const point = (ts: number, mem: number | null) => ({ ts, cpu_pct: null, load1: null, mem_committed: mem, disk_free: null, rx: null, tx: null });

async function loadSetup(budget: boolean) {
  const w = await world();
  const sink = telegramSink();
  w.app.deps.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => (await sink.handle(input, init)) ?? new Response("unexpected", { status: 500 })) as typeof fetch;
  await configure(w.admin, { load: { cpu_pct: 0, mem_pct: 80, minutes: 5, cooldown_minutes: 60 } });
  const orig = w.fake.op.bind(w.fake);
  w.fake.op = async (req) => {
    const r = await orig(req);
    if (req.path !== "/v1/node/status") return r;
    return { ...r, body: { ...(r.body as object), memory: budget ? { budget_bytes: BUDGET } : {} } };
  };
  return { w, texts: sink.texts };
}

/** Eight one-minute points ending now, each at `pct` percent of the budget. */
const series = (w: World, pct: number) => {
  const now = w.app.deps.now();
  w.fake.nodeSeries = Array.from({ length: 8 }, (_, i) => point(now - (7 - i) * 60_000, (BUDGET * pct) / 100));
};

describe("load monitor memory hook", () => {
  it("alerts when committed memory stays over the budget percentage, once per cooldown", async () => {
    const { w, texts } = await loadSetup(true);
    series(w, 90);
    await runJobs(w.app.deps, [LOAD_MONITOR_JOB]);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("High memory");
    expect(texts[0]).toContain("80%");

    w.app.tick(2 * 60_000);
    series(w, 90);
    await runJobs(w.app.deps, [LOAD_MONITOR_JOB]);
    expect(texts).toHaveLength(1);

    w.app.tick(61 * 60_000);
    series(w, 90);
    await runJobs(w.app.deps, [LOAD_MONITOR_JOB]);
    expect(texts).toHaveLength(2);
  });

  it("does not alert on a single dip below the threshold, or without a memory budget", async () => {
    const { w, texts } = await loadSetup(true);
    const now = w.app.deps.now();
    w.fake.nodeSeries = Array.from({ length: 8 }, (_, i) => point(now - (7 - i) * 60_000, (BUDGET * (i === 4 ? 10 : 90)) / 100));
    await runJobs(w.app.deps, [LOAD_MONITOR_JOB]);
    expect(texts).toEqual([]);

    const none = await loadSetup(false);
    series(none.w, 99);
    await runJobs(none.w.app.deps, [LOAD_MONITOR_JOB]);
    expect(none.texts).toEqual([]);
  });

  it("does not alert before the window is covered", async () => {
    const { w, texts } = await loadSetup(true);
    const now = w.app.deps.now();
    w.fake.nodeSeries = Array.from({ length: 3 }, (_, i) => point(now - (2 - i) * 60_000, (BUDGET * 99) / 100));
    await runJobs(w.app.deps, [LOAD_MONITOR_JOB]);
    expect(texts).toEqual([]);
  });
});
