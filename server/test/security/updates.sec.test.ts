// Security edge cases for live updates, notices and first-boot bootstrap: admin-only apply with re-auth, version and
// checksum handling, size caps, notice content as plain data, and bootstrap input validation.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addUser, enableTotp, errCode, PW, signIn } from "../auth/helpers.ts";
import { testApp, type TestApp } from "../harness.ts";
import { ensureMigrated } from "../../src/db/migrate.ts";
import { sha256Hex } from "../../src/crypto/hash.ts";
import { applyHost, checksumFor, RESTART_EXIT_CODE } from "../../src/updates/apply.ts";
import { runJobs } from "../../src/jobs/runner.ts";
import { UPDATE_CHECK_JOB } from "../../src/updates/updates.ts";
import { applyBootstrap, BootstrapError, type BootstrapIo } from "../../src/setup/bootstrap.ts";
import type { RuntimeConnector } from "../../src/runtime/connection.ts";

const TARBALL = new TextEncoder().encode("pretend tarball bytes");
const NAME = "runtime-web-1.1.0.tar.gz";
const original = { ...applyHost };
const H = "a".repeat(64);

type Sums = string | ((good: string) => string);

/** Admin + plain user on a Runtime Web at 1.0.0. The fake GitHub serves SHA256SUMS and the tarball (or overrides). */
async function setup(opts: { sums?: Sums; tarball?: () => Response } = {}) {
  const good = await sha256Hex(TARBALL);
  const urls: string[] = [];
  const f = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url.endsWith("/SHA256SUMS")) {
      const s = opts.sums ?? `${good}  ${NAME}\n`;
      return new Response(typeof s === "function" ? s(good) : s);
    }
    if (url.endsWith(`/${NAME}`)) return opts.tarball ? opts.tarball() : new Response(TARBALL);
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  const app = testApp({ fetch: f, version: "1.0.0", runtimeConnector: {} as RuntimeConnector });
  await ensureMigrated(app.deps.storage.db);
  await addUser(app, "root@x.test", { admin: true });
  await addUser(app, "plain@x.test");
  return { app, urls, admin: await signIn(app, "root@x.test"), plain: await signIn(app, "plain@x.test") };
}

let dir: string;
let exits: number[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rtweb-sec-upd-"));
  exits = [];
  applyHost.dataDir = () => dir;
  applyHost.exit = (c) => void exits.push(c);
});
afterEach(() => {
  Object.assign(applyHost, original);
  rmSync(dir, { recursive: true, force: true });
});

const apply = (c: { call: (m: string, p: string, b?: unknown) => Promise<Response> }, body: object) =>
  c.call("POST", "/api/admin/updates/apply", body);

describe("apply: who and how", () => {
  it("a non-admin gets 403 and nothing is downloaded", async () => {
    const { plain, urls } = await setup();
    const res = await apply(plain, { version: "1.1.0", password: PW });
    expect(res.status).toBe(403);
    expect(urls).toEqual([]);
    expect(exits).toEqual([]);
  });

  it("an anonymous caller gets 401", async () => {
    const { app, urls } = await setup();
    expect([401, 403]).toContain((await app.call("POST", "/api/admin/updates/apply", { body: { version: "1.1.0", password: PW } })).status);
    expect(urls).toEqual([]);
  });

  it("a wrong password is 401 and downloads nothing", async () => {
    const { admin, urls } = await setup();
    expect((await apply(admin, { version: "1.1.0", password: "not the password" })).status).toBe(401);
    expect(urls).toEqual([]);
    expect(exits).toEqual([]);
  });

  it("a non-string password (object, number) is rejected without downloading", async () => {
    const { admin, urls } = await setup();
    expect((await apply(admin, { version: "1.1.0", password: { $ne: null } })).status).toBe(401);
    expect((await apply(admin, { version: "1.1.0", password: 12345 })).status).toBe(401);
    expect(urls).toEqual([]);
  });

  it("with 2FA on, a missing or wrong TOTP code changes nothing", async () => {
    const { app, admin, urls } = await setup();
    await enableTotp(app, admin);
    const missing = await apply(admin, { version: "1.1.0", password: PW });
    expect(missing.status).toBe(422);
    const wrong = await apply(admin, { version: "1.1.0", password: PW, code: "000000" });
    expect(wrong.status).toBe(401);
    expect(urls).toEqual([]);
    expect(exits).toEqual([]);
  });
});

describe("apply: version strings", () => {
  it.each(["../x", "1.2.3-evil", "999.0.0;rm", "1.1.0/../../x", "1.1.0\n", "1.1", "1.1.0.1", "$(reboot)", "", "v"])(
    "refuses %j as a version, before any download",
    async (version) => {
      const { admin, urls } = await setup();
      const res = await apply(admin, { version, password: PW });
      expect(res.status).toBe(422);
      expect(urls).toEqual([]);
      expect(exits).toEqual([]);
    },
  );

  it("refuses a non-string version", async () => {
    const { admin, urls } = await setup();
    expect((await apply(admin, { version: ["1.1.0"], password: PW })).status).toBe(422);
    expect((await apply(admin, { version: { v: "1.1.0" }, password: PW })).status).toBe(422);
    expect((await apply(admin, { password: PW })).status).toBe(422);
    expect(urls).toEqual([]);
  });

  it("refuses a downgrade and the equal version, including with a leading v", async () => {
    const { admin, urls } = await setup();
    for (const v of ["0.9.9", "1.0.0", "v1.0.0", "0.0.1"]) {
      expect((await apply(admin, { version: v, password: PW })).status).toBe(409);
    }
    expect(urls).toEqual([]);
  });

  it("a leading v is accepted and the release path has exactly one v", async () => {
    const { admin, urls } = await setup();
    const res = await apply(admin, { version: "v1.1.0", password: PW });
    expect(res.status).toBe(202);
    expect(urls[0]).toBe("https://github.com/21-ci/runtime-web/releases/download/v1.1.0/SHA256SUMS");
  });
});

describe("apply: checksums and size", () => {
  it("a tarball whose sha256 differs from the listed one is not staged", async () => {
    const { admin } = await setup({ sums: `${"0".repeat(64)}  ${NAME}\n` });
    const res = await apply(admin, { version: "1.1.0", password: PW });
    expect(await errCode(res)).toBe("checksum_mismatch");
    expect(exits).toEqual([]);
  });

  it("a SHA256SUMS that does not list the file is refused", async () => {
    const { admin } = await setup({ sums: `${H}  runtime-web-1.1.0.tar.gz.sig\n` });
    expect(await errCode(await apply(admin, { version: "1.1.0", password: PW }))).toBe("checksum_missing");
    expect(exits).toEqual([]);
  });

  it("an empty SHA256SUMS is refused", async () => {
    const { admin } = await setup({ sums: "" });
    expect(await errCode(await apply(admin, { version: "1.1.0", password: PW }))).toBe("checksum_missing");
  });

  it("a file name differing only in case does not match", async () => {
    const { admin } = await setup({ sums: (g) => `${g}  RUNTIME-WEB-1.1.0.TAR.GZ\n` });
    expect(await errCode(await apply(admin, { version: "1.1.0", password: PW }))).toBe("checksum_missing");
    expect(exits).toEqual([]);
  });

  it("conflicting duplicate lines for the file fail closed and stage nothing", async () => {
    const { admin } = await setup({ sums: (g) => `${"0".repeat(64)}  ${NAME}\n${g}  ${NAME}\n` });
    const res = await apply(admin, { version: "1.1.0", password: PW });
    expect(res.status).not.toBe(202);
    expect(exits).toEqual([]);
  });

  it("an uppercase hex checksum for the right file is accepted (case-insensitive compare)", async () => {
    const { admin } = await setup({ sums: (g) => `${g.toUpperCase()}  ${NAME}\n` });
    expect((await apply(admin, { version: "1.1.0", password: PW })).status).toBe(202);
  });

  it("an oversized SHA256SUMS is refused before the tarball is fetched", async () => {
    const { admin, urls } = await setup({ sums: "x".repeat(64 * 1024 + 1) });
    expect(await errCode(await apply(admin, { version: "1.1.0", password: PW }))).toBe("download_too_large");
    expect(urls.some((u) => u.endsWith(NAME))).toBe(false);
  });

  it("an oversized tarball (over 200 MB) is refused and nothing is staged", async () => {
    const chunk = new Uint8Array(4 << 20);
    const { admin } = await setup({
      tarball: () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (let i = 0; i < 51; i++) controller.enqueue(chunk);
              controller.close();
            },
          }),
        ),
    });
    expect(await errCode(await apply(admin, { version: "1.1.0", password: PW }))).toBe("download_too_large");
    expect(exits).toEqual([]);
  });

  it("a failed download (HTTP 500) is 502 and stages nothing", async () => {
    const { admin } = await setup({ tarball: () => new Response("boom", { status: 500 }) });
    expect(await errCode(await apply(admin, { version: "1.1.0", password: PW }))).toBe("download_failed");
    expect(exits).toEqual([]);
  });

  it("checksumFor never matches a line with extra text after the file name", () => {
    expect(checksumFor(`${H}  ${NAME} extra\n`, NAME)).toBeNull();
    expect(checksumFor(`${H}  ${NAME}\n`, `${NAME}x`)).toBeNull();
  });
});

describe("notices", () => {
  const ADVISORY = {
    ghsa_id: "GHSA-aaaa-bbbb-cccc",
    state: "published",
    severity: "high",
    summary: '<img src=x onerror="alert(1)"><b>boom</b>',
    description: "<script>alert(2)</script> bad",
    html_url: "https://evil.test/phish",
    vulnerabilities: [{ vulnerable_version_range: ">= 1.0.0, < 1.2.0", patched_versions: "1.2.0" }],
  };

  async function notices(advisories: unknown[]) {
    const f = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/security-advisories")) return Response.json(url.includes("runtime-web") ? advisories : []);
      return Response.json([]);
    }) as typeof fetch;
    const app = testApp({ fetch: f, version: "1.1.0" });
    await ensureMigrated(app.deps.storage.db);
    await addUser(app, "root@x.test", { admin: true });
    await addUser(app, "plain@x.test");
    await runJobs(app.deps, [UPDATE_CHECK_JOB]);
    return { app, plain: await signIn(app, "plain@x.test") };
  }
  type Item = { id: string; kind: string; severity: string; title: string; body: string; url: string };
  const list = async (c: { call: (m: string, p: string) => Promise<Response> }) =>
    ((await (await c.call("GET", "/api/notices")).json()) as { items: Item[] }).items;

  it("HTML in an advisory stays a plain string in the API", async () => {
    const { plain } = await notices([ADVISORY]);
    const res = await plain.call("GET", "/api/notices");
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    const item = ((await res.json()) as { items: Item[] }).items.find((i) => i.kind === "advisory");
    expect(item?.title).toBe('<img src=x onerror="alert(1)"><b>boom</b>');
    expect(item?.body).toContain("<script>alert(2)</script>");
  });

  it("an advisory link is always the repository advisory page, never the claimed html_url", async () => {
    const { plain } = await notices([ADVISORY]);
    const item = (await list(plain)).find((i) => i.kind === "advisory");
    expect(item?.url).toBe("https://github.com/21-ci/runtime-web/security/advisories/GHSA-aaaa-bbbb-cccc");
  });

  it("malformed GHSA ids, drafts and unknown ranges produce no notice", async () => {
    const { plain } = await notices([
      { ...ADVISORY, ghsa_id: "GHSA-../../x" },
      { ...ADVISORY, ghsa_id: "ghsa-aaaa-bbbb-cccc" },
      { ...ADVISORY, ghsa_id: "GHSA-aaaa-bbbb-cccd", state: "draft" },
      { ...ADVISORY, ghsa_id: "GHSA-aaaa-bbbb-cccf", vulnerabilities: [{ vulnerable_version_range: "> 1.0.0; drop table" }] },
    ]);
    expect((await list(plain)).filter((i) => i.kind === "advisory")).toEqual([]);
  });

  it("an unknown severity from GitHub falls back to medium rather than being trusted", async () => {
    const { plain } = await notices([{ ...ADVISORY, severity: "<script>" }]);
    expect((await list(plain)).find((i) => i.kind === "advisory")?.severity).toBe("medium");
  });

  it("dismissing an unknown or malformed id is 404 and touches nothing", async () => {
    const { plain } = await notices([ADVISORY]);
    const before = (await list(plain)).map((i) => i.id).sort();
    for (const id of ["nope", "%2e%2e%2fx", "advisory-rtweb-ghsa-aaaa-bbbb-cccc' OR '1'='1"]) {
      expect((await plain.call("POST", `/api/notices/${id}/dismiss`)).status).toBe(404);
    }
    expect((await list(plain)).map((i) => i.id).sort()).toEqual(before);
  });

  it("dismissing a real notice hides it only for the caller", async () => {
    const { app, plain } = await notices([ADVISORY]);
    const admin = await signIn(app, "root@x.test");
    const id = "advisory-rtweb-ghsa-aaaa-bbbb-cccc";
    expect((await plain.call("POST", `/api/notices/${id}/dismiss`)).status).toBe(204);
    expect((await list(plain)).map((i) => i.id)).not.toContain(id);
    expect((await list(admin)).map((i) => i.id)).toContain(id);
  });

  it("dismiss without a session is 401", async () => {
    const { app } = await notices([ADVISORY]);
    expect([401, 403]).toContain((await app.call("POST", "/api/notices/advisory-rtweb-ghsa-aaaa-bbbb-cccc/dismiss")).status);
  });
});

describe("bootstrap", () => {
  const PASSWORD = "correct horse battery";
  const base = { admin: { email: "Boss@Example.com", password: PASSWORD }, org: { slug: "acme", name: "Acme" } };

  function io(files: Record<string, string>, logs: string[] = []): BootstrapIo & { files: Record<string, string>; secrets: string[] } {
    const secrets: string[] = [];
    return {
      files,
      secrets,
      read: async (p) => {
        if (!(p in files)) throw new Error("ENOENT");
        return files[p] as string;
      },
      remove: async (p) => void Reflect.deleteProperty(files, p),
      writeSecret: async (c) => {
        secrets.push(c);
        files["creds"] = c;
        return "creds";
      },
      log: (m) => logs.push(m),
    };
  }

  async function fresh() {
    const app = testApp();
    await ensureMigrated(app.deps.storage.db);
    return app;
  }
  const count = async (app: TestApp, sql = "SELECT COUNT(*) AS n FROM users") =>
    (await app.deps.storage.db.first<{ n: number }>(sql))?.n ?? 0;

  it("a top-level JSON array or scalar is rejected and the file is kept", async () => {
    for (const body of ["[]", "null", "42", '"admin"']) {
      const app = await fresh();
      const f = io({ "/b.json": body });
      await expect(applyBootstrap(app.deps, "/b.json", f)).rejects.toBeInstanceOf(BootstrapError);
      expect(await count(app)).toBe(0);
      expect(f.files["/b.json"]).toBe(body);
    }
  });

  it.each([
    ["admin missing", { org: base.org }],
    ["admin email invalid", { ...base, admin: { email: "not-an-email", password: PASSWORD } }],
    ["admin email with spaces", { ...base, admin: { email: "a b@c.d", password: PASSWORD } }],
    ["admin password missing (no generation for admin)", { ...base, admin: { email: "boss@example.com" } }],
    ["admin password is a number", { ...base, admin: { email: "boss@example.com", password: 123456789012 } }],
    ["password and password_file both", { ...base, admin: { email: "boss@example.com", password: PASSWORD, password_file: "/pw" } }],
    ["password_file unreadable", { ...base, admin: { email: "boss@example.com", password_file: "/missing" } }],
    ["users not an array", { ...base, users: { email: "x@y.z" } }],
    ["user is a string", { ...base, users: ["x@y.z"] }],
    ["duplicate user email", { ...base, users: [{ email: "boss@example.com", role: "member" }] }],
    ["user role owner-like", { ...base, users: [{ email: "x@y.z", role: "superadmin" }] }],
    ["user weak password", { ...base, users: [{ email: "x@y.z", role: "member", password: "short" }] }],
    ["org slug with traversal", { ...base, org: { slug: "../etc", name: "x" } }],
    ["org name empty", { ...base, org: { slug: "acme", name: "   " } }],
    ["org name too long", { ...base, org: { slug: "acme", name: "x".repeat(201) } }],
    ["org not an object", { ...base, org: "acme" }],
    ["users without an org", { admin: base.admin, users: [{ email: "x@y.z", role: "member" }] }],
    ["settings not boolean", { ...base, settings: { vuln_scan_enabled: "false" } }],
    ["auto_lock enabled not boolean", { ...base, settings: { auto_lock: { enabled: "yes", level: "low" } } }],
    ["auto_lock level outside the list", { ...base, settings: { auto_lock: { enabled: true, level: "critical" } } }],
    ["settings not an object", { ...base, settings: [] }],
  ])("rejects: %s", async (_n, body) => {
    const app = await fresh();
    const f = io({ "/b.json": JSON.stringify(body), "/pw": PASSWORD });
    await expect(applyBootstrap(app.deps, "/b.json", f)).rejects.toBeInstanceOf(BootstrapError);
    expect(await count(app)).toBe(0);
    expect(f.files["/b.json"]).toBeDefined();
    expect(f.secrets).toEqual([]);
  });

  it("a password_file error never echoes the file content", async () => {
    const app = await fresh();
    const secret = "hunter2-do-not-echo";
    const f = io({ "/b.json": JSON.stringify({ admin: { email: "a@b.c", password_file: "/pw" }, org: base.org }), "/pw": `${secret}\n` });
    const err = await applyBootstrap(app.deps, "/b.json", f).catch((e: Error) => e);
    expect(String(err)).not.toContain(secret);
  });

  it("unknown keys grant nothing: a user cannot become instance admin through the file", async () => {
    const app = await fresh();
    const f = io({
      "/b.json": JSON.stringify({
        ...base,
        root: true,
        instance_admin: true,
        users: [{ email: "dev@example.com", role: "member", instance_admin: true, admin: true, password: PASSWORD }],
        settings: { vuln_scan_enabled: true, instance_admin: true, bogus: 1 },
      }),
    });
    expect(await applyBootstrap(app.deps, "/b.json", f)).toBe("applied");
    expect(await count(app, "SELECT COUNT(*) AS n FROM users WHERE instance_admin = 1")).toBe(1);
    expect(await count(app, "SELECT COUNT(*) AS n FROM users WHERE email = 'dev@example.com' AND instance_admin = 1")).toBe(0);
  });

  it("admin with a missing password writes nothing, even when a generated-password place exists", async () => {
    const app = await fresh();
    const f = io({ "/b.json": JSON.stringify({ admin: { email: "boss@example.com" }, users: [{ email: "dev@example.com", role: "member" }], org: base.org }) });
    await expect(applyBootstrap(app.deps, "/b.json", f)).rejects.toBeInstanceOf(BootstrapError);
    expect(await count(app)).toBe(0);
    expect(f.secrets).toEqual([]);
  });

  it("generated user passwords go to the secret file and never to the log", async () => {
    const app = await fresh();
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log");
    const f = io({ "/b.json": JSON.stringify({ ...base, users: [{ email: "dev@example.com", role: "member" }] }) }, logs);
    expect(await applyBootstrap(app.deps, "/b.json", f)).toBe("applied");
    const generated = (f.files["creds"] ?? "").trim().split("\t")[1] as string;
    expect(generated.length).toBeGreaterThanOrEqual(20);
    expect(logs.join("\n")).not.toContain(generated);
    expect(JSON.stringify(spy.mock.calls)).not.toContain(generated);
    expect(logs.join("\n")).toContain("creds");
    spy.mockRestore();
  });

  it("without a place to write generated passwords it refuses before creating anyone", async () => {
    const app = await fresh();
    const f = io({ "/b.json": JSON.stringify({ ...base, users: [{ email: "dev@example.com", role: "member" }] }) });
    const noSecret = { read: f.read, remove: f.remove };
    await expect(applyBootstrap(app.deps, "/b.json", noSecret)).rejects.toBeInstanceOf(BootstrapError);
    expect(await count(app)).toBe(0);
  });

  it("a skipped run still removes the secrets file, and a failed removal is logged without its content", async () => {
    const app = await fresh();
    const logs: string[] = [];
    const f = io({ "/b.json": JSON.stringify(base) }, logs);
    expect(await applyBootstrap(app.deps, "/b.json", f)).toBe("applied");
    f.files["/b.json"] = JSON.stringify(base);
    expect(await applyBootstrap(app.deps, "/b.json", f)).toBe("skipped");
    expect(f.files["/b.json"]).toBeUndefined();
    f.files["/b.json"] = JSON.stringify(base);
    f.remove = async () => {
      throw new Error(`EACCES ${PASSWORD}`);
    };
    expect(await applyBootstrap(app.deps, "/b.json", f)).toBe("skipped");
    expect(logs.join("\n")).toContain("could not be removed");
    expect(logs.join("\n")).not.toContain(PASSWORD);
  });

  it("a second run is ignored even with a different admin, and creates nothing", async () => {
    const app = await fresh();
    const f = io({ "/b.json": JSON.stringify(base) });
    expect(await applyBootstrap(app.deps, "/b.json", f)).toBe("applied");
    f.files["/b.json"] = JSON.stringify({ admin: { email: "evil@example.com", password: PASSWORD } });
    expect(await applyBootstrap(app.deps, "/b.json", f)).toBe("skipped");
    expect(await count(app)).toBe(1);
    expect(await count(app, "SELECT COUNT(*) AS n FROM users WHERE email = 'evil@example.com'")).toBe(0);
  });

  it("the admin email is normalised, the password is stored hashed", async () => {
    const app = await fresh();
    const f = io({ "/b.json": JSON.stringify(base) });
    await applyBootstrap(app.deps, "/b.json", f);
    const row = await app.deps.storage.db.first<{ pw_hash: string }>("SELECT pw_hash FROM users WHERE email = 'boss@example.com'");
    expect(row?.pw_hash).toBeDefined();
    expect(row?.pw_hash).not.toContain(PASSWORD);
  });

  it("a file that cannot be read is an error, not a silent skip", async () => {
    const app = await fresh();
    await expect(applyBootstrap(app.deps, "/absent.json", io({}))).rejects.toBeInstanceOf(BootstrapError);
    expect(await count(app)).toBe(0);
  });
});

describe("checksum file on disk", () => {
  it("the staged tarball is exactly the verified bytes", async () => {
    const { admin } = await setup();
    expect((await apply(admin, { version: "1.1.0", password: PW })).status).toBe(202);
    expect(readFileSync(join(dir, "updates", NAME))).toEqual(Buffer.from(TARBALL));
    expect(exits).toEqual([RESTART_EXIT_CODE]);
  });
});
