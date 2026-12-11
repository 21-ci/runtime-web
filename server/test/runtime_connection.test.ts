import { describe, expect, it } from "vitest";
import { addUser, errCode, signIn } from "./auth/helpers.ts";
import { testApp } from "./harness.ts";
import { ensureMigrated } from "../src/db/migrate.ts";
import { standaloneConnector } from "../src/standalone/connection.ts";
import { FakeRtCtl } from "./fakes/rtctl.ts";

const TOKEN = "op-token-secret-123";

/** A fake control API: version is public, node/status needs the operator token. */
function fakeRuntime(opts: { down?: boolean; seen?: Request[] } = {}): typeof fetch {
  return async (input, init) => {
    const req = new Request(input, init);
    opts.seen?.push(req);
    if (opts.down) throw new TypeError("connect ECONNREFUSED");
    const path = new URL(req.url).pathname;
    if (path === "/v1/version") return Response.json({ version: "1.2.3" });
    if (req.headers.get("authorization") !== `Bearer ${TOKEN}`) return Response.json({ error: { code: "unauthorized" } }, { status: 401 });
    if (path === "/v1/node/status") return Response.json({ ok: true });
    return Response.json({ error: { code: "not_found" } }, { status: 404 });
  };
}

async function setup(f: typeof fetch = fakeRuntime(), fromEnv: { url: string; token: string } | null = null) {
  const app = testApp();
  await ensureMigrated(app.deps.storage.db);
  app.deps.runtimeConnector = standaloneConnector({ deps: app.deps, fetch: f, fromEnv, resolve: async () => [{ address: "127.0.0.1", family: 4 }] });
  await addUser(app, "root@x.test", { admin: true });
  await addUser(app, "plain@x.test");
  return { app, admin: await signIn(app, "root@x.test"), plain: await signIn(app, "plain@x.test") };
}

describe("/api/runtime (embedded)", () => {
  it("reports the node it runs on and refuses changes with 409 mode_embedded", async () => {
    const app = testApp({ rtctl: new FakeRtCtl() });
    await ensureMigrated(app.deps.storage.db);
    await addUser(app, "root@x.test", { admin: true });
    const admin = await signIn(app, "root@x.test");
    const g = await admin.call("GET", "/api/runtime");
    expect(g.status).toBe(200);
    expect(await g.json()).toMatchObject({ mode: "embedded", connected: true });
    const p = await admin.call("PUT", "/api/runtime", { url: "http://127.0.0.1:1", token: TOKEN });
    expect(p.status).toBe(409);
    expect(await errCode(p)).toBe("mode_embedded");
    const d = await admin.call("DELETE", "/api/runtime");
    expect(await errCode(d)).toBe("mode_embedded");
  });
});

describe("/api/runtime (standalone)", () => {
  it("starts unconfigured", async () => {
    const { admin } = await setup();
    expect(await (await admin.call("GET", "/api/runtime")).json()).toEqual({ connected: false, status: "unconfigured", mode: "standalone" });
  });

  it("connects after validating, never echoes the token, and stores it sealed", async () => {
    const seen: Request[] = [];
    const { app, admin } = await setup(fakeRuntime({ seen }));
    const res = await admin.call("PUT", "/api/runtime", { url: "http://127.0.0.1:18081/", token: TOKEN });
    const text = await res.text();
    expect(res.status).toBe(200);
    expect(text).not.toContain(TOKEN);
    expect(JSON.parse(text)).toMatchObject({ connected: true, url: "http://127.0.0.1:18081", version: "1.2.3", status: "ok", mode: "standalone" });
    expect(seen.map((r) => new URL(r.url).pathname)).toEqual(["/v1/version", "/v1/node/status"]);
    expect(seen.every((r) => r.redirect === "manual" && !r.headers.has("cookie"))).toBe(true);
    const row = await app.deps.storage.db.first<{ value: string }>("SELECT value FROM settings WHERE key = 'runtime.connection'");
    expect(row?.value).not.toContain(TOKEN);
    expect((await (await admin.call("GET", "/api/runtime")).text())).not.toContain(TOKEN);
  });

  it("reports a refused token and an unreachable runtime distinctly, storing nothing", async () => {
    const { app, admin } = await setup();
    const bad = await admin.call("PUT", "/api/runtime", { url: "http://127.0.0.1:18081", token: "wrong-token-xyz" });
    expect(bad.status).toBe(422);
    expect(await errCode(bad)).toBe("runtime_unauthorized");
    const down = await setup(fakeRuntime({ down: true }));
    const r = await down.admin.call("PUT", "/api/runtime", { url: "http://127.0.0.1:18081", token: TOKEN });
    expect(await errCode(r)).toBe("runtime_unreachable");
    expect(await app.deps.storage.db.first("SELECT 1 FROM settings WHERE key = 'runtime.connection'")).toBeNull();
  });

  it("refuses URLs with paths, credentials or plain http to a public host", async () => {
    const app = testApp();
    await ensureMigrated(app.deps.storage.db);
    app.deps.runtimeConnector = standaloneConnector({ deps: app.deps, fetch: fakeRuntime(), resolve: async () => [{ address: "93.184.216.34", family: 4 }] });
    await addUser(app, "root@x.test", { admin: true });
    const admin = await signIn(app, "root@x.test");
    for (const url of ["http://rt.example.com", "https://u:p@rt.example.com", "https://rt.example.com/v1", "ftp://rt.example.com", 5]) {
      const r = await admin.call("PUT", "/api/runtime", { url, token: TOKEN });
      expect(r.status, String(url)).toBe(422);
      expect(await errCode(r)).toBe("invalid");
    }
  });

  it("is instance-admin only and requires a recent sign-in", async () => {
    const { app, admin, plain } = await setup();
    const p = await plain.call("PUT", "/api/runtime", { url: "http://127.0.0.1:18081", token: TOKEN });
    expect(p.status).toBe(403);
    expect(((await (await plain.call("GET", "/api/runtime")).json()) as { url?: string }).url).toBeUndefined();
    app.tick(16 * 60_000);
    const stale = await admin.call("PUT", "/api/runtime", { url: "http://127.0.0.1:18081", token: TOKEN });
    expect(stale.status).toBe(403);
    expect(await errCode(stale)).toBe("reauth_required");
  });

  it("detaches without touching the runtime", async () => {
    const seen: Request[] = [];
    const { admin } = await setup(fakeRuntime({ seen }));
    await admin.call("PUT", "/api/runtime", { url: "http://127.0.0.1:18081", token: TOKEN });
    seen.length = 0;
    const d = await admin.call("DELETE", "/api/runtime");
    expect(d.status).toBe(200);
    expect(await d.json()).toEqual({ connected: false, status: "unconfigured", mode: "standalone" });
    expect(seen.filter((r) => r.method !== "GET")).toEqual([]);
  });

  it("refuses changes when the environment sets the runtime", async () => {
    const { admin } = await setup(fakeRuntime(), { url: "http://127.0.0.1:18081", token: TOKEN });
    expect(await errCode(await admin.call("PUT", "/api/runtime", { url: "http://127.0.0.1:18081", token: TOKEN }))).toBe("runtime_managed_by_env");
    expect(await errCode(await admin.call("DELETE", "/api/runtime"))).toBe("runtime_managed_by_env");
  });
});
