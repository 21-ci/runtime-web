import { describe, expect, it, vi } from "vitest";
import { testApp } from "../harness.ts";
import { applyBootstrap, BootstrapError, type BootstrapIo } from "../../src/setup/bootstrap.ts";
import { ensureMigrated } from "../../src/db/migrate.ts";

const PW = "correct horse battery";
const base = { admin: { email: "Boss@Example.com", password: PW }, org: { slug: "acme", name: "Acme" } };

function io(files: Record<string, string>, logs: string[] = []): BootstrapIo & { files: Record<string, string> } {
  return {
    files,
    read: async (p) => {
      if (!(p in files)) throw new Error("ENOENT");
      return files[p] as string;
    },
    remove: async (p) => void Reflect.deleteProperty(files, p),
    writeSecret: async (c) => {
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

describe("bootstrap", () => {
  it("applies once: admin, users, org, settings; removes the file", async () => {
    const app = await fresh();
    const f = io({ "/b.json": JSON.stringify({ ...base, users: [{ email: "dev@example.com", role: "member" }], settings: { vuln_scan_enabled: false, update_check_enabled: false, auto_lock: { enabled: true, level: "medium" } } }) });
    expect(await applyBootstrap(app.deps, "/b.json", f)).toBe("applied");
    const db = app.deps.storage.db;
    expect((await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE instance_admin = 1 AND email = 'boss@example.com'"))?.n).toBe(1);
    expect((await db.first<{ role: string }>("SELECT m.role FROM members m JOIN users u ON u.id = m.user_id WHERE u.email = 'dev@example.com'"))?.role).toBe("member");
    expect((await db.first<{ value: string }>("SELECT value FROM settings WHERE key = 'security.vuln_scan_enabled'"))?.value).toBe("false");
    expect(JSON.parse((await db.first<{ value: string }>("SELECT value FROM settings WHERE key = 'security.auto_lock_default'"))?.value ?? "")).toEqual({ enabled: true, level: "medium" });
    expect(f.files["/b.json"]).toBeUndefined();
    expect(f.files["creds"]).toMatch(/^dev@example.com\t\S{20}\n$/);
    f.files["/b.json"] = JSON.stringify(base);
    expect(await applyBootstrap(app.deps, "/b.json", f)).toBe("skipped");
  });

  it("is ignored when users already exist", async () => {
    const app = await fresh();
    const now = Date.now();
    await app.deps.storage.db.run("INSERT INTO users (id, email, name, pw_hash, must_change, instance_admin, disabled, created_at, updated_at) VALUES ('u1','a@b.c','A','x',0,1,0,?,?)", [now, now]);
    const f = io({ "/b.json": JSON.stringify(base) });
    expect(await applyBootstrap(app.deps, "/b.json", f)).toBe("skipped");
    expect(f.files["/b.json"]).toBeUndefined();
    expect((await app.deps.storage.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users"))?.n).toBe(1);
  });

  it.each([
    ["not json", "{"],
    ["short password", JSON.stringify({ ...base, admin: { email: "a@b.c", password: "short" } })],
    ["bad level", JSON.stringify({ ...base, settings: { auto_lock: { enabled: true, level: "critical" } } })],
    ["bad role", JSON.stringify({ ...base, users: [{ email: "x@y.z", role: "root" }] })],
  ])("rejects a bad file (%s) without writing", async (_n, body) => {
    const app = await fresh();
    await expect(applyBootstrap(app.deps, "/b.json", io({ "/b.json": body }))).rejects.toBeInstanceOf(BootstrapError);
    expect((await app.deps.storage.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM users"))?.n).toBe(0);
  });

  it("reads password_file and never logs the password", async () => {
    const app = await fresh();
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log");
    const f = io({ "/b.json": JSON.stringify({ admin: { email: "a@b.c", password_file: "/pw" }, org: base.org }), "/pw": `${PW}\n` }, logs);
    await applyBootstrap(app.deps, "/b.json", f);
    expect(logs.join("\n") + JSON.stringify(spy.mock.calls)).not.toContain(PW);
    const row = await app.deps.storage.db.first<{ pw_hash: string }>("SELECT pw_hash FROM users WHERE email = 'a@b.c'");
    expect(await app.deps.hasher?.verify(row?.pw_hash ?? "", PW)).toBe(true);
    spy.mockRestore();
  });
});
