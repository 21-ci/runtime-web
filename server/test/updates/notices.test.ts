import { describe, expect, it } from "vitest";
import { addUser, signIn } from "../auth/helpers.ts";
import { testApp } from "../harness.ts";
import { ensureMigrated } from "../../src/db/migrate.ts";
import { runJobs } from "../../src/jobs/runner.ts";
import { UPDATE_CHECK_JOB } from "../../src/updates/updates.ts";
import { rangeAffects } from "../../src/notices/notices.ts";

const ADVISORIES = [
  { ghsa_id: "GHSA-aaaa-bbbb-cccc", state: "published", severity: "high", summary: "Hit", description: "bad", vulnerabilities: [{ vulnerable_version_range: ">= 1.0.0, < 1.2.0", patched_versions: "1.2.0" }] },
  { ghsa_id: "GHSA-dddd-eeee-ffff", state: "published", severity: "critical", summary: "Miss", vulnerabilities: [{ vulnerable_version_range: "< 0.5.0" }] },
];

async function setup() {
  const urls: string[] = [];
  const f = (async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("/security-advisories")) return Response.json(url.includes("runtime-web") ? ADVISORIES : []);
    return Response.json([{ tag_name: url.includes("runtime-web") ? "v1.5.0" : "v0.0.1", draft: false, prerelease: false }]);
  }) as typeof fetch;
  const app = testApp({ fetch: f, version: "1.1.0" });
  await ensureMigrated(app.deps.storage.db);
  await addUser(app, "root@x.test", { admin: true });
  await addUser(app, "plain@x.test");
  return { app, urls, admin: await signIn(app, "root@x.test"), plain: await signIn(app, "plain@x.test") };
}
type Item = { id: string; kind: string; severity: string; url: string };
const list = async (c: { call: (m: string, p: string) => Promise<Response> }) => ((await (await c.call("GET", "/api/notices")).json()) as { items: Item[] }).items;

describe("rangeAffects", () => {
  it("evaluates GitHub ranges", () => {
    expect(rangeAffects("1.1.0", ">= 1.0.0, < 1.2.0")).toBe(true);
    expect(rangeAffects("1.2.0", ">= 1.0.0, < 1.2.0")).toBe(false);
    expect(rangeAffects("1.1.0", "garbage")).toBeNull();
    expect(rangeAffects("dev", "< 1.0.0")).toBeNull();
  });
});

describe("notices", () => {
  it("lists a newer release and the advisory that affects the running version, not the one that does not", async () => {
    const { app, plain } = await setup();
    await runJobs(app.deps, [UPDATE_CHECK_JOB]);
    const items = await list(plain);
    expect(items.map((i) => i.id).sort()).toEqual(["advisory-rtweb-ghsa-aaaa-bbbb-cccc", "update-rtweb-1.5.0"]);
    expect(items.find((i) => i.kind === "advisory")).toMatchObject({ severity: "high", url: "https://github.com/21-ci/runtime-web/security/advisories/GHSA-aaaa-bbbb-cccc" });
  });

  it("dismisses per user only", async () => {
    const { app, admin, plain } = await setup();
    await runJobs(app.deps, [UPDATE_CHECK_JOB]);
    await list(plain);
    expect((await plain.call("POST", "/api/notices/update-rtweb-1.5.0/dismiss")).status).toBe(204);
    expect((await list(plain)).map((i) => i.id)).not.toContain("update-rtweb-1.5.0");
    expect((await list(admin)).map((i) => i.id)).toContain("update-rtweb-1.5.0");
    expect((await plain.call("POST", "/api/notices/nope/dismiss")).status).toBe(404);
  });

  it("needs a session", async () => {
    const { app } = await setup();
    expect((await app.call("GET", "/api/notices")).status).toBe(401);
  });

  it("with vulnerability scanning off: no advisory notices and no advisory requests", async () => {
    const { app, urls, admin, plain } = await setup();
    await runJobs(app.deps, [UPDATE_CHECK_JOB]);
    expect((await list(plain)).some((i) => i.kind === "advisory")).toBe(true);
    const res = await admin.call("PUT", "/api/admin/updates", { vuln_scan_enabled: false });
    expect(((await res.json()) as { vuln_scan_enabled: boolean }).vuln_scan_enabled).toBe(false);
    urls.length = 0;
    app.tick(7 * 3_600_000);
    const items = await list(plain);
    expect(items.some((i) => i.kind === "advisory")).toBe(false);
    expect(items.some((i) => i.kind === "update")).toBe(true);
    expect(urls.filter((u) => u.includes("security-advisories"))).toEqual([]);
  });

  it("only an instance admin flips the scan switch", async () => {
    const { plain } = await setup();
    expect((await plain.call("PUT", "/api/admin/updates", { vuln_scan_enabled: false })).status).toBe(403);
  });
});
