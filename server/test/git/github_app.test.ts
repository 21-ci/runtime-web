import { generateKeyPairSync, createVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { addUser, signIn } from "../auth/helpers.ts";
import { hex, hmacSha256 } from "../../src/crypto/hash.ts";
import { appJwt, installationToken, verifyAppWebhook } from "../../src/git/github_app.ts";
import { GIT, gitWorld, SHA_NEW } from "./helpers.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }) as string;

async function setup() {
  const calls: { url: string; auth: string | null }[] = [];
  let mints = 0;
  const w = await gitWorld();
  const orig = w.app.deps.fetch as typeof fetch;
  w.app.deps.fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://github.com/login/oauth/access_token") return Response.json({ access_token: "ghu_good" });
    if (url.startsWith("https://api.github.com/user/installations")) return Response.json({ installations: [{ id: 7 }] });
    if (!url.startsWith("https://api.github.com/app") && !url.startsWith("https://api.github.com/installation")) return orig(input, init);
    calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    if (url.endsWith("/access_tokens")) return Response.json({ token: `ghs_${++mints}`, expires_at: new Date(Date.now() + 3600_000).toISOString() }, { status: 201 });
    if (/\/app\/installations\/\d+$/.test(url)) return Response.json({ id: Number(url.split("/").pop()), account: { login: "acme" } });
    if (url.includes("/app/installations")) return Response.json([{ id: 7, account: { login: "acme" } }]);
    return Response.json({ repositories: [{ full_name: "acme/hello", default_branch: "main", private: true }] });
  };
  await addUser(w.app, "root@x.test", { admin: true });
  const admin = await signIn(w.app, "root@x.test");
  return { w, admin, calls };
}

describe("github app", () => {
  it("stores secrets sealed and never returns them; admin only", async () => {
    const { w, admin } = await setup();
    expect((await w.owner.call("PUT", "/api/admin/github-app", { app_id: "1", slug: "x" })).status).toBe(403);
    const res = await admin.call("PUT", "/api/admin/github-app", { app_id: "12", slug: "my-app", private_key: PEM, webhook_secret: "whsec" });
    const text = await res.text();
    expect(JSON.parse(text)).toMatchObject({ app_id: "12", slug: "my-app", has_private_key: true, has_webhook_secret: true });
    expect(text).not.toContain("whsec");
    expect(text).not.toContain("PRIVATE KEY");
    const raw = (await w.app.deps.storage.db.first<{ value: string }>("SELECT value FROM settings WHERE key = 'github_app'"))?.value ?? "";
    expect(raw).not.toContain("whsec");
    expect(raw).not.toContain("PRIVATE KEY");
    expect(await (await admin.call("GET", "/api/admin/github-app")).json()).toMatchObject({ app_id: "12", has_private_key: true });
  });

  it("signs a verifiable RS256 JWT, caches installation tokens, verifies webhooks", async () => {
    const { w, admin, calls } = await setup();
    await admin.call("PUT", "/api/admin/github-app", { app_id: "12", slug: "my-app", private_key: PEM, webhook_secret: "whsec" });
    const d = w.app.deps;
    const [h, p, s] = (await appJwt(d)).split(".") as [string, string, string];
    expect(createVerify("RSA-SHA256").update(`${h}.${p}`).verify(publicKey, Buffer.from(s, "base64url"))).toBe(true);
    expect(JSON.parse(Buffer.from(p, "base64url").toString()).iss).toBe("12");
    expect(await installationToken(d, "7")).toBe(await installationToken(d, "7"));
    expect(calls.filter((c) => c.url.endsWith("/access_tokens"))).toHaveLength(1);

    const body = new TextEncoder().encode("{}");
    const sig = hex(await hmacSha256("whsec", body));
    expect(await verifyAppWebhook(d, new Headers({ "x-hub-signature-256": `sha256=${sig}` }), body)).toBe(true);
    expect(await verifyAppWebhook(d, new Headers({ "x-hub-signature-256": `sha256=${"0".repeat(64)}` }), body)).toBe(false);
  });

  const bind = (w: Awaited<ReturnType<typeof setup>>["w"], org: string, id: string) =>
    w.app.deps.storage.db.run("INSERT INTO github_installations (installation_id, org_id, account, created_at) VALUES (?, ?, 'acme', 0)", [id, org]);

  it("binds an installation to the org of the admin who connects it, and only that org sees it", async () => {
    const { w, admin } = await setup();
    await admin.call("PUT", "/api/admin/github-app", { app_id: "12", slug: "my-app", private_key: PEM, client_id: "Iv1.abc", client_secret: "cs" });
    const member = await w.user("m@example.com", "member");
    expect((await member.call("POST", "/api/orgs/acme/github/connect")).status).toBe(403);
    const { url } = (await (await w.owner.call("POST", "/api/orgs/acme/github/connect")).json()) as { url: string };
    const state = new URL(url).searchParams.get("state") ?? "";
    expect(url).toContain("/apps/my-app/installations/new");
    expect((await w.owner.call("GET", "/api/github/setup?installation_id=7&state=forged&code=good")).status).toBe(400);
    expect((await admin.call("GET", `/api/github/setup?installation_id=7&state=${state}&code=good`)).status).toBe(400);
    const done = await w.owner.call("GET", `/api/github/setup?installation_id=7&state=${state}&code=good`);
    expect(done.status).toBe(302);
    // The state is single-use.
    expect((await w.owner.call("GET", `/api/github/setup?installation_id=7&state=${state}&code=good`)).status).toBe(400);
    expect(await (await w.owner.call("GET", "/api/orgs/acme/github/installations")).json()).toEqual({ items: [{ id: "7", account: "acme" }] });

    // Another org sees nothing, cannot list repos, cannot link, and cannot claim it.
    const beta = await w.addOrg("beta");
    expect(await (await admin.call("GET", "/api/orgs/beta/github/installations")).json()).toEqual({ items: [] });
    expect((await admin.call("GET", "/api/orgs/beta/github/installations/7/repos")).status).toBe(404);
    const other = (await (await admin.call("POST", "/api/orgs/beta/github/connect")).json()) as { url: string };
    const claim = await admin.call("GET", `/api/github/setup?installation_id=7&state=${new URL(other.url).searchParams.get("state")}&code=good`);
    expect(claim.status).toBe(409);
    expect(await w.app.deps.storage.db.first("SELECT 1 AS x FROM github_installations WHERE org_id = ?", [beta.id])).toBeNull();
  });

  it("refuses to link or mint for an installation the org does not own", async () => {
    const { w, admin } = await setup();
    await admin.call("PUT", "/api/admin/github-app", { app_id: "12", slug: "my-app", private_key: PEM });
    const res = await w.owner.call("POST", GIT, { provider: "github", base_url: "https://github.com", repo: "acme/hello", branch: "main", installation_id: "99" });
    expect(res.status).toBe(404);
    await bind(w, "org_other", "8");
    expect((await w.owner.call("POST", GIT, { provider: "github", base_url: "https://github.com", repo: "acme/hello", branch: "main", installation_id: "8" })).status).toBe(404);
  });

  it("lists installations and repos for org members", async () => {
    const { w, admin } = await setup();
    await admin.call("PUT", "/api/admin/github-app", { app_id: "12", slug: "my-app", private_key: PEM });
    await bind(w, w.org.id, "7");
    expect(await (await w.owner.call("GET", "/api/orgs/acme/github/installations")).json()).toEqual({ items: [{ id: "7", account: "acme" }] });
    const repos = await (await w.owner.call("GET", "/api/orgs/acme/github/installations/7/repos")).json();
    expect(repos).toEqual({ items: [{ full_name: "acme/hello", default_branch: "main", private: true }] });
  });

  it("deploys through an installation link using the minted token, not a PAT", async () => {
    const { w, admin } = await setup();
    await admin.call("PUT", "/api/admin/github-app", { app_id: "12", slug: "my-app", private_key: PEM });
    await bind(w, w.org.id, "7");
    const bad = await w.owner.call("POST", GIT, { provider: "github", base_url: "https://github.com", repo: "acme/hello", branch: "main", installation_id: "7", token: "x" });
    expect(bad.status).toBe(422);
    const { hook, secret } = await w.link({ token: undefined, installation_id: "7" });
    const row = await w.app.deps.storage.db.first<{ t: unknown; i: string }>("SELECT token_sealed AS t, installation_id AS i FROM git_links WHERE hook_id = ?", [hook]);
    expect(row).toMatchObject({ t: null, i: "7" });
    expect((await w.push(hook, secret, SHA_NEW)).status).toBeLessThan(300);
    await w.tick();
    expect(w.host.calls.some((c) => c.auth?.startsWith("Bearer ghs_"))).toBe(true);
  });
});
