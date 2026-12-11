import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const KEYS = [
  "RTWEB_DATA_DIR", "RTWEB_WEB_DIST", "RTWEB_PORT", "RTWEB_HOST", "RTWEB_VERSION", "RTWEB_ORIGIN", "RTWEB_APPS_URL",
  "RTWEB_INSECURE_COOKIES", "RTWEB_TRUSTED_PROXIES", "RTWEB_SEAL_KEY", "RTWEB_SEAL_KEY_FILE", "RTWEB_SETUP_TOKEN",
  "RTWEB_SETUP_TOKEN_FILE", "RTWEB_RUNTIME_URL", "RTWEB_RUNTIME_TOKEN", "RTWEB_RUNTIME_TOKEN_FILE", "RTWEB_BOOTSTRAP_FILE",
];
const saved: Record<string, string | undefined> = {};

const freePort = () => new Promise<number>((ok) => {
  const s = createServer().listen(0, "127.0.0.1", () => {
    const p = (s.address() as AddressInfo).port;
    s.close(() => ok(p));
  });
});

const get = (port: number, path: string, headers: Record<string, string> = {}, method = "GET", body?: string) =>
  new Promise<{ status: number; text: string }>((ok, fail) => {
    const r = request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      let t = "";
      res.on("data", (d) => (t += d));
      res.on("end", () => ok({ status: res.statusCode ?? 0, text: t }));
    });
    r.on("error", fail);
    r.end(body);
  });

async function boot(env: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), "sa-main-"));
  const dist = join(dir, "dist");
  await mkdir(dist);
  await writeFile(join(dist, "index.html"), "<html>console</html>");
  const port = await freePort();
  Object.assign(process.env, {
    RTWEB_DATA_DIR: join(dir, "data"), RTWEB_WEB_DIST: dist, RTWEB_PORT: String(port), RTWEB_HOST: "127.0.0.1",
    RTWEB_VERSION: "1.0.0", RTWEB_ORIGIN: `http://127.0.0.1:${port}`, RTWEB_APPS_URL: "http://apps.localtest.me",
    RTWEB_INSECURE_COOKIES: "1", ...env,
  });
  const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.resetModules();
  await import("../../src/standalone/main.ts");
  return { dir, port, exit, log, err, data: join(dir, "data") };
}

const settle = async (cond: () => boolean) => {
  for (let i = 0; i < 100 && !cond(); i++) await new Promise((r) => setTimeout(r, 20));
};

beforeEach(() => {
  for (const k of KEYS) {
    saved[k] = process.env[k];
    Reflect.deleteProperty(process.env, k);
  }
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) Reflect.deleteProperty(process.env, k);
    else process.env[k] = saved[k];
  }
  process.removeAllListeners("SIGTERM");
  process.removeAllListeners("SIGINT");
  vi.restoreAllMocks();
});

describe("standalone console process", () => {
  it("boots on a fresh data dir, serves the API and SPA, and shuts down on SIGTERM", async () => {
    const m = await boot({ RTWEB_TRUSTED_PROXIES: "127.0.0.1,::1/128", RTWEB_BOOTSTRAP_FILE: "" });
    await settle(() => m.log.mock.calls.some((c) => String(c[0]).includes("(standalone) on")));
    const logs = m.log.mock.calls.map((c) => String(c[0])).join("\n");
    expect(logs).toContain("first-run setup token");
    const token = (await readFile(join(m.data, "setup.token"), "utf8")).trim();
    expect(logs).toContain(token);
    expect(((await stat(join(m.data, "seal.key"))).mode & 0o777)).toBe(0o600);

    const h = await get(m.port, "/healthz", { "x-forwarded-for": "9.9.9.9", "x-rt-client-ip": "6.6.6.6" });
    expect(h.status).toBe(200);
    expect(JSON.parse(h.text)).toMatchObject({ ok: true, version: "1.0.0" });
    expect((await get(m.port, "/healthz", {}, "HEAD")).text).toBe("");
    expect((await get(m.port, "/")).text).toContain("console");
    const post = await get(m.port, "/api/auth/login", { "content-type": "application/json" }, "POST", JSON.stringify({ email: "a@b.co", password: "x" }));
    expect(post.status).toBeGreaterThanOrEqual(400);
    expect(post.status).toBeLessThan(500);

    process.emit("SIGTERM");
    await settle(() => m.exit.mock.calls.length > 0);
    expect(m.exit).toHaveBeenCalledWith(0);
    expect(m.log.mock.calls.some((c) => String(c[0]).includes("SIGTERM: shutting down"))).toBe(true);
  });

  it("reuses persisted secrets and applies a bootstrap file once", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sa-boot-"));
    const bf = join(dir, "bootstrap.json");
    await writeFile(bf, JSON.stringify({ admin: { email: "root@example.com", password: "correct-horse-battery-9X!" } }));
    const sealFile = join(dir, "seal");
    await writeFile(sealFile, `${Buffer.alloc(32, 7).toString("base64")}\n`);
    const m = await boot({ RTWEB_SEAL_KEY_FILE: sealFile, RTWEB_SETUP_TOKEN: "tok-from-env", RTWEB_BOOTSTRAP_FILE: bf });
    await settle(() => m.log.mock.calls.some((c) => String(c[0]).includes("(standalone) on")));
    expect(m.err.mock.calls).toEqual([]);
    await expect(stat(bf)).rejects.toThrow();
    await expect(stat(join(m.data, "seal.key"))).rejects.toThrow();
    expect((await get(m.port, "/healthz")).status).toBe(200);
    process.emit("SIGINT");
    await settle(() => m.exit.mock.calls.length > 0);
    expect(m.exit).toHaveBeenCalledWith(0);
  });

  it("drops an invalid staged update and keeps running", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sa-stage-"));
    const data = join(dir, "data");
    await mkdir(join(data, "updates"), { recursive: true });
    const marker = join(data, "updates", "staged.json");
    await writeFile(marker, JSON.stringify({ version: "1.0.1", file: "runtime-web-1.0.1.tar.gz", sha256: "a".repeat(64) }));
    await writeFile(join(data, "updates", "runtime-web-1.0.1.tar.gz"), "not a tarball");
    const m = await boot({ RTWEB_DATA_DIR: data });
    await settle(() => m.log.mock.calls.some((c) => String(c[0]).includes("(standalone) on")));
    expect(m.err.mock.calls.some((c) => String(c[0]).includes("staged update not installed") && String(c[1]).includes("sha256 mismatch"))).toBe(true);
    await expect(stat(marker)).rejects.toThrow();
    expect(m.exit).not.toHaveBeenCalledWith(75);
    process.emit("SIGTERM");
    await settle(() => m.exit.mock.calls.length > 0);
  });

  it.each([
    [{ RTWEB_SEAL_KEY: Buffer.alloc(32).toString("base64"), RTWEB_SEAL_KEY_FILE: "/nonexistent" }, /both set/],
    [{ RTWEB_RUNTIME_URL: "http://127.0.0.1:1" }, /go together/],
    [{ RTWEB_TRUSTED_PROXIES: "not-an-ip" }, /not an IP or CIDR/],
  ])("refuses a bad configuration %#", async (env, msg) => {
    const m = await boot(env);
    await settle(() => m.exit.mock.calls.length > 0);
    expect(m.exit).toHaveBeenCalledWith(1);
    expect(String(m.err.mock.calls[0]?.[0])).toMatch(msg);
  });
});
