import { mkdtempSync, existsSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addUser, signIn, PW } from "../auth/helpers.ts";
import { testApp } from "../harness.ts";
import { ensureMigrated } from "../../src/db/migrate.ts";
import { applyHost, checksumFor, RESTART_EXIT_CODE } from "../../src/updates/apply.ts";
import { sha256Hex } from "../../src/crypto/hash.ts";
import type { RuntimeConnector } from "../../src/runtime/connection.ts";

const TARBALL = new TextEncoder().encode("pretend tarball bytes");
const original = { ...applyHost };

async function setup(opts: { sums?: (good: string) => string; standalone?: boolean } = {}) {
  const good = await sha256Hex(TARBALL);
  const urls: string[] = [];
  const f = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url.endsWith("/SHA256SUMS")) return new Response((opts.sums ?? ((g) => `${g}  runtime-web-1.1.0.tar.gz\n`))(good));
    if (url.endsWith("/runtime-web-1.1.0.tar.gz")) return new Response(TARBALL);
    return new Response("no", { status: 404 });
  }) as typeof fetch;
  const app = testApp({ fetch: f, version: "1.0.0", ...(opts.standalone === false ? {} : { runtimeConnector: {} as RuntimeConnector }) });
  await ensureMigrated(app.deps.storage.db);
  await addUser(app, "root@x.test", { admin: true });
  await addUser(app, "plain@x.test");
  return { app, urls, admin: await signIn(app, "root@x.test"), plain: await signIn(app, "plain@x.test") };
}

let dir: string;
let exits: number[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rtweb-upd-"));
  exits = [];
  applyHost.dataDir = () => dir;
  applyHost.exit = (c) => void exits.push(c);
});
afterEach(() => Object.assign(applyHost, original));

const apply = (c: { call: (m: string, p: string, b?: unknown) => Promise<Response> }, body: object) => c.call("POST", "/api/admin/updates/apply", body);
const errCode = async (r: Response) => ((await r.json()) as { error: { code: string } }).error.code;

describe("apply update", () => {
  it("stages a verified release and asks the supervisor for a restart (standalone)", async () => {
    const { admin } = await setup();
    const res = await apply(admin, { version: "1.1.0", password: PW });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ version: "1.1.0", mode: "standalone", status: "staged" });
    expect(exits).toEqual([RESTART_EXIT_CODE]);
    expect(readdirSync(join(dir, "updates")).sort()).toEqual(["runtime-web-1.1.0.tar.gz", "staged.json"]);
    expect(JSON.parse(readFileSync(join(dir, "updates", "staged.json"), "utf8"))).toMatchObject({ version: "1.1.0", sha256: await sha256Hex(TARBALL) });
  });

  it("refuses a tarball whose sha256 differs from SHA256SUMS, staging nothing", async () => {
    const { admin } = await setup({ sums: () => `${"0".repeat(64)}  runtime-web-1.1.0.tar.gz\n` });
    const res = await apply(admin, { version: "1.1.0", password: PW });
    expect(res.status).toBe(502);
    expect(await errCode(res)).toBe("checksum_mismatch");
    expect(exits).toEqual([]);
    expect(existsSync(join(dir, "updates"))).toBe(false);
  });

  it("refuses a release SHA256SUMS does not list", async () => {
    const { admin } = await setup({ sums: (g) => `${g}  other.tar.gz\n` });
    const res = await apply(admin, { version: "1.1.0", password: PW });
    expect(await errCode(res)).toBe("checksum_missing");
    expect(exits).toEqual([]);
  });

  it("refuses a downgrade or the running version without downloading", async () => {
    const { admin, urls } = await setup();
    for (const v of ["0.9.0", "1.0.0"]) {
      const res = await apply(admin, { version: v, password: PW });
      expect(res.status).toBe(409);
      expect(await errCode(res)).toBe("downgrade_refused");
    }
    expect(urls).toEqual([]);
    expect(exits).toEqual([]);
  });

  it("only takes a plain release version", async () => {
    const { admin, urls } = await setup();
    const res = await apply(admin, { version: "1.1.0/../../x", password: PW });
    expect(res.status).toBe(422);
    expect(urls).toEqual([]);
  });

  it("is for instance admins only", async () => {
    const { plain, urls } = await setup();
    expect((await apply(plain, { version: "1.1.0", password: PW })).status).toBe(403);
    expect(urls).toEqual([]);
    expect(exits).toEqual([]);
  });

  it("needs the admin's password again", async () => {
    const { admin, urls } = await setup();
    expect((await apply(admin, { version: "1.1.0", password: "wrong wrong wrong" })).status).toBe(401);
    expect((await apply(admin, { version: "1.1.0" })).status).toBe(401);
    expect(urls).toEqual([]);
    expect(exits).toEqual([]);
  });

  it("embedded mode without a deploy key changes nothing", async () => {
    const { admin } = await setup({ standalone: false });
    applyHost.updateKey = () => undefined;
    const res = await apply(admin, { version: "1.1.0", password: PW });
    expect(res.status).toBe(409);
    expect(await errCode(res)).toBe("update_key_missing");
  });
});

describe("checksumFor", () => {
  it("matches the exact file name, text or binary marker", () => {
    const h = "a".repeat(64);
    expect(checksumFor(`${h}  a.tar.gz\n${"b".repeat(64)} *b.tar.gz\n`, "b.tar.gz")).toBe("b".repeat(64));
    expect(checksumFor(`${h}  xa.tar.gz\n`, "a.tar.gz")).toBeNull();
  });
});
