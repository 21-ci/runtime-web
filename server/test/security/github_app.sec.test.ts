// Security edge cases for the GitHub App: installation isolation between orgs, connect-state handling,
// admin-only configuration, secret non-disclosure, PEM validation, token cache scoping, webhook signatures.

import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { addUser, signIn, type Client } from "../auth/helpers.ts";
import { hex, hmacSha256 } from "../../src/crypto/hash.ts";
import { appJwt, installationToken, verifyAppWebhook } from "../../src/git/github_app.ts";
import { delivery, gitWorld, GIT, SHA_NEW, type GitWorld } from "../git/helpers.ts";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
const PEM_BODY = PEM.split("\n").filter((l) => l && !l.startsWith("-----")).join("").slice(0, 40);

type Calls = { url: string; auth: string | null }[];

/** A GitHub stand-in that mints per-installation tokens expiring on the app's own clock. */
async function setup() {
  const calls: Calls = [];
  let mints = 0;
  const w = await gitWorld();
  const orig = w.app.deps.fetch as typeof fetch;
  w.app.deps.fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://github.com/login/oauth/access_token") {
      const body: { code: string; client_secret: string } = JSON.parse(String(init?.body));
      if (body.client_secret !== "client-secret-value" || body.code === "rejected") return Response.json({ error: "bad_verification_code" });
      return Response.json({ access_token: `ghu_${body.code}` });
    }
    if (url.startsWith("https://api.github.com/user/installations")) {
      const tok = new Headers(init?.headers).get("authorization");
      return Response.json({ installations: [{ id: tok === "Bearer ghu_good" ? 7 : 99 }] });
    }
    if (!url.startsWith("https://api.github.com/app") && !url.startsWith("https://api.github.com/installation")) return orig(input, init);
    calls.push({ url, auth: new Headers(init?.headers).get("authorization") });
    if (url.endsWith("/access_tokens")) {
      const id = url.split("/").at(-2);
      return Response.json({ token: `ghs_${id}_${++mints}`, expires_at: new Date(w.app.deps.now() + 3600_000).toISOString() }, { status: 201 });
    }
    if (/\/app\/installations\/\d+$/.test(url)) return Response.json({ id: Number(url.split("/").pop()), account: { login: "acme" } });
    if (url.includes("/app/installations")) return Response.json([{ id: 7, account: { login: "acme" } }]);
    return Response.json({ repositories: [{ full_name: "acme/hello", default_branch: "main", private: true }] });
  };
  await addUser(w.app, "root@x.test", { admin: true });
  const admin: Client = await signIn(w.app, "root@x.test");
  return { w, admin, calls };
}

async function configure(admin: Client, extra: Record<string, unknown> = {}) {
  const res = await admin.call("PUT", "/api/admin/github-app", { app_id: "12", slug: "my-app", private_key: PEM, webhook_secret: "whsec", client_id: "Iv1.abc", client_secret: "client-secret-value", ...extra });
  expect(res.status).toBe(200);
  return res;
}

async function bind(w: GitWorld, org: string, id: string) {
  await w.app.deps.storage.db.run("INSERT INTO github_installations (installation_id, org_id, account, created_at) VALUES (?, ?, 'acme', 0)", [id, org]);
}

/** A second org with its own owner, signed in. */
async function betaOrg(w: GitWorld) {
  const beta = await w.addOrg("beta");
  const uid = await addUser(w.app, "bowner@x.test");
  await w.app.deps.storage.db.run("INSERT INTO members (org_id, user_id, role, created_at) VALUES (?, ?, 'owner', 0)", [beta.id, uid]);
  const c = await signIn(w.app, "bowner@x.test");
  return { beta, c };
}

const linkBody = (installation_id: string) => ({ provider: "github", base_url: "https://github.com", repo: "acme/hello", branch: "main", installation_id });

describe("github app security: installation isolation", () => {
  it("org B cannot list org A's installations or their repos", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    await bind(w, w.org.id, "7");
    const { c } = await betaOrg(w);
    expect(await (await c.call("GET", "/api/orgs/beta/github/installations")).json()).toEqual({ items: [] });
    expect((await c.call("GET", "/api/orgs/beta/github/installations/7/repos")).status).toBe(404);
    expect((await admin.call("GET", "/api/orgs/beta/github/installations/7/repos")).status).toBe(404);
  });

  it("org B cannot link a repo using org A's installation", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    await bind(w, w.org.id, "7");
    const { c } = await betaOrg(w);
    const made = await c.call("POST", "/api/orgs/beta/apps", { project: "default", environment: "production", slug: "hello-b", template: "http" });
    expect(made.status, await made.clone().text()).toBe(201);
    expect((await c.call("POST", "/api/orgs/beta/apps/hello-b/git", linkBody("7"))).status).toBe(404);
    expect(await w.app.deps.storage.db.first("SELECT 1 AS x FROM git_links WHERE org_id = 'org_beta'")).toBeNull();
  });

  it("an installation rebound to another org cannot be linked by the original org", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    await bind(w, w.org.id, "7");
    await w.app.deps.storage.db.run("UPDATE github_installations SET org_id = 'org_beta' WHERE installation_id = '7'");
    expect((await w.owner.call("POST", GIT, linkBody("7"))).status).toBe(404);
  });

  it("a delivery never mints a token for a link whose installation moved to another org", async () => {
    const { w, admin, calls } = await setup();
    await configure(admin);
    await bind(w, w.org.id, "7");
    const { hook, secret } = await w.link({ token: undefined, installation_id: "7" });
    await w.app.deps.storage.db.run("UPDATE github_installations SET org_id = 'org_beta' WHERE installation_id = '7'");
    expect((await w.push(hook, secret, SHA_NEW)).status).toBeLessThan(300);
    await w.tick();
    expect(calls.filter((c) => c.url.endsWith("/access_tokens"))).toHaveLength(0);
    expect(w.host.calls.some((c) => c.auth?.startsWith("Bearer ghs_"))).toBe(false);
    expect((await delivery(w, SHA_NEW))?.state).not.toBe("succeeded");
  });

  it("malformed installation ids are refused before a link is created", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    await bind(w, w.org.id, "7");
    for (const id of ["0x7", "7 ", "7;drop", "-7", "123456789012345678901234"]) {
      const res = await w.owner.call("POST", GIT, linkBody(id));
      expect([404, 422], id).toContain(res.status);
    }
    expect(await w.app.deps.storage.db.first("SELECT 1 AS x FROM git_links WHERE installation_id IS NOT NULL")).toBeNull();
  });
});

describe("github app security: connect state", () => {
  const connectState = async (c: Client, org = "acme") => {
    const { url } = (await (await c.call("POST", `/api/orgs/${org}/github/connect`)).json()) as { url: string };
    return new URL(url).searchParams.get("state") ?? "";
  };

  it("forged, empty and garbage states are refused", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    for (const state of ["", "forged", "a".repeat(43), "%00"]) {
      expect((await w.owner.call("GET", `/api/github/setup?installation_id=7&state=${state}`)).status).toBe(400);
    }
    expect((await w.owner.call("GET", "/api/github/setup?installation_id=7")).status).toBe(400);
    expect(await w.app.deps.storage.db.first("SELECT 1 AS x FROM github_installations WHERE installation_id = '7'")).toBeNull();
  });

  it("a state issued to one user cannot be redeemed by another member of the same org", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    const state = await connectState(w.owner);
    const other = await w.user("second@example.com", "owner");
    expect((await other.call("GET", `/api/github/setup?installation_id=7&state=${state}`)).status).toBe(400);
    expect((await admin.call("GET", `/api/github/setup?installation_id=7&state=${state}`)).status).toBe(400);
    // The rejected attempts must not consume the state for its rightful owner.
    expect((await w.owner.call("GET", `/api/github/setup?installation_id=7&state=${state}&code=good`)).status).toBe(302);
  });

  it("a state expires after its TTL", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    const state = await connectState(w.owner);
    w.app.tick(601_000);
    expect((await w.owner.call("GET", `/api/github/setup?installation_id=7&state=${state}`)).status).toBe(400);
  });

  it("a state is single-use, even for a different installation id", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    const state = await connectState(w.owner);
    expect((await w.owner.call("GET", `/api/github/setup?installation_id=7&state=${state}&code=good`)).status).toBe(302);
    expect((await w.owner.call("GET", `/api/github/setup?installation_id=8&state=${state}`)).status).toBe(400);
    expect(await w.app.deps.storage.db.first("SELECT 1 AS x FROM github_installations WHERE installation_id = '8'")).toBeNull();
  });

  it("a state cannot claim an installation already bound to a different org", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    await bind(w, "org_beta", "7");
    const state = await connectState(w.owner);
    expect((await w.owner.call("GET", `/api/github/setup?installation_id=7&state=${state}&code=good`)).status).toBe(409);
    expect(await w.app.deps.storage.db.first("SELECT org_id FROM github_installations WHERE installation_id = '7'")).toEqual({ org_id: "org_beta" });
  });

  it("a non-admin member cannot start connect, and connect needs a configured App", async () => {
    const { w, admin } = await setup();
    const member = await w.user("m@example.com", "member");
    expect((await member.call("POST", "/api/orgs/acme/github/connect")).status).toBe(403);
    expect((await w.owner.call("POST", "/api/orgs/acme/github/connect")).status).toBe(409);
    await configure(admin);
    expect((await member.call("POST", "/api/orgs/acme/github/connect")).status).toBe(403);
  });

  it("a non-member cannot connect, list or read an org's installations", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    await bind(w, w.org.id, "7");
    const outsider = await w.user("out@example.com", null);
    expect((await outsider.call("POST", "/api/orgs/acme/github/connect")).status).toBe(404);
    expect((await outsider.call("GET", "/api/orgs/acme/github/installations")).status).toBe(404);
    expect((await outsider.call("GET", "/api/orgs/acme/github/installations/7/repos")).status).toBe(404);
  });

  it("an anonymous caller cannot redeem a valid state", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    const state = await connectState(w.owner);
    const res = await w.app.fetch(new Request(`http://localhost/api/github/setup?installation_id=7&state=${state}`));
    expect(res.status).toBe(401);
    expect(await w.app.deps.storage.db.first("SELECT 1 AS x FROM github_installations WHERE installation_id = '7'")).toBeNull();
  });

  it("a non-numeric installation_id is refused before any GitHub call", async () => {
    const { w, admin, calls } = await setup();
    await configure(admin);
    const state = await connectState(w.owner);
    for (const id of ["abc", "-1", "1e3", "7%2F..%2F"]) {
      expect((await w.owner.call("GET", `/api/github/setup?installation_id=${id}&state=${state}`)).status).toBe(422);
    }
    expect(calls.filter((c) => c.url.includes("/app/installations/"))).toHaveLength(0);
  });

  it("the setup redirect needs a code, and the code's GitHub user must own the installation", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    const codeOf = async (r: Response): Promise<string> => {
      const body: { error: { code: string } } = await r.json();
      return body.error.code;
    };
    const missing = await connectState(w.owner);
    const r1 = await w.owner.call("GET", `/api/github/setup?installation_id=7&state=${missing}`);
    expect(r1.status).toBe(400);
    expect(await codeOf(r1)).toBe("github_code_required");
    // A forged installation_id: the code belongs to a user who has only installation 99.
    const forged = await connectState(w.owner);
    const r2 = await w.owner.call("GET", `/api/github/setup?installation_id=7&state=${forged}&code=other`);
    expect(r2.status).toBe(403);
    expect(await codeOf(r2)).toBe("github_installation_forbidden");
    const bad = await connectState(w.owner);
    expect((await w.owner.call("GET", `/api/github/setup?installation_id=7&state=${bad}&code=rejected`)).status).toBe(403);
    expect(await w.app.deps.storage.db.first("SELECT 1 AS x FROM github_installations WHERE installation_id = '7'")).toBeNull();
  });

  it("the OAuth client secret is sealed and never returned", async () => {
    const { admin } = await setup();
    const text = JSON.stringify(await (await configure(admin)).json());
    expect(text).not.toContain("client-secret-value");
    expect(text).toContain('"has_client_secret":true');
  });
});

describe("github app security: admin-only configuration and secrets", () => {
  it("an org admin (not an instance admin) and an owner cannot PUT or GET the App config", async () => {
    const { w } = await setup();
    const orgAdmin = await w.user("oa@example.com", "admin");
    expect((await orgAdmin.call("PUT", "/api/admin/github-app", { app_id: "1", slug: "x", private_key: PEM })).status).toBe(403);
    expect((await w.owner.call("PUT", "/api/admin/github-app", { app_id: "1", slug: "x" })).status).toBe(403);
    expect((await w.owner.call("GET", "/api/admin/github-app")).status).toBe(403);
    expect(await w.app.deps.storage.db.first("SELECT 1 AS x FROM settings WHERE key = 'github_app'")).toBeNull();
  });

  it("an anonymous caller cannot PUT the App config", async () => {
    const { w } = await setup();
    const res = await w.app.fetch(new Request("http://localhost/api/admin/github-app", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ app_id: "1", slug: "x" }) }));
    expect([401, 403]).toContain(res.status);
    expect(await w.app.deps.storage.db.first("SELECT 1 AS x FROM settings WHERE key = 'github_app'")).toBeNull();
  });

  it("private key and webhook secret never appear in PUT or GET responses", async () => {
    const { admin } = await setup();
    const putText = await (await configure(admin)).text();
    const getText = await (await admin.call("GET", "/api/admin/github-app")).text();
    for (const text of [putText, getText]) {
      expect(text).not.toContain("PRIVATE KEY");
      expect(text).not.toContain(PEM_BODY);
      expect(text).not.toContain("whsec");
    }
  });

  it("private key and webhook secret are not written to the audit log", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    const rows = await w.app.deps.storage.db.all<{ action: string; data: string | null }>("SELECT action, data FROM audit");
    expect(rows.some((r) => r.action === "github_app.update")).toBe(true);
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain("PRIVATE KEY");
    expect(dump).not.toContain(PEM_BODY);
    expect(dump).not.toContain("whsec");
  });

  it("key and secret are stored sealed, never as plaintext in settings", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    const raw = (await w.app.deps.storage.db.first<{ value: string }>("SELECT value FROM settings WHERE key = 'github_app'"))?.value ?? "";
    expect(raw).not.toContain(PEM_BODY);
    expect(raw).not.toContain("whsec");
    expect(raw).not.toContain("BEGIN");
  });

  it("a PUT without private_key keeps the stored key", async () => {
    const { admin, w } = await setup();
    await configure(admin);
    await admin.call("PUT", "/api/admin/github-app", { app_id: "13", slug: "my-app" });
    expect(await (await admin.call("GET", "/api/admin/github-app")).json()).toMatchObject({ app_id: "13", has_private_key: true, has_webhook_secret: true });
    expect(await appJwt(w.app.deps)).toBeTruthy();
  });

  it.each([
    ["plain text", "not a key"],
    ["public key armor", "-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----"],
    ["truncated armor", "-----BEGIN PRIVATE KEY-----\nAAAA"],
    ["unterminated armor with trailing junk", "-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY----- junk"],
    ["non-string", 12345],
  ])("rejects an invalid PEM: %s", async (_name, value) => {
    const { admin, w } = await setup();
    const res = await admin.call("PUT", "/api/admin/github-app", { app_id: "12", slug: "my-app", private_key: value });
    expect(res.status).toBe(422);
    expect(await w.app.deps.storage.db.first("SELECT 1 AS x FROM settings WHERE key = 'github_app'")).toBeNull();
  });

  it("rejects PEM armor whose body is not a usable RSA key", async () => {
    const { admin } = await setup();
    const fake = "-----BEGIN PRIVATE KEY-----\nAAAAAAAAAAAAAAAA\n-----END PRIVATE KEY-----";
    expect((await admin.call("PUT", "/api/admin/github-app", { app_id: "12", slug: "my-app", private_key: fake })).status).toBe(422);
  });

  it("rejects malformed app_id and slug values", async () => {
    const { admin } = await setup();
    for (const body of [{ app_id: "1/../2" }, { app_id: "x" }, { app_id: "1".repeat(21) }, { slug: "a/b" }, { slug: "" }, { slug: "x".repeat(101) }]) {
      const res = await admin.call("PUT", "/api/admin/github-app", { app_id: "12", slug: "my-app", ...body });
      expect(res.status, JSON.stringify(body)).toBe(422);
    }
  });

  it("rejects empty or oversized webhook secrets", async () => {
    const { admin } = await setup();
    expect((await admin.call("PUT", "/api/admin/github-app", { app_id: "12", slug: "my-app", webhook_secret: "" })).status).toBe(422);
    expect((await admin.call("PUT", "/api/admin/github-app", { app_id: "12", slug: "my-app", webhook_secret: "s".repeat(257) })).status).toBe(422);
  });
});

describe("github app security: installation token cache", () => {
  it("tokens are minted and cached per installation, never shared across installations", async () => {
    const { w, admin, calls } = await setup();
    await configure(admin);
    const d = w.app.deps;
    const a = await installationToken(d, "7");
    const b = await installationToken(d, "8");
    expect(a).not.toBe(b);
    expect(a).toContain("_7_");
    expect(b).toContain("_8_");
    expect(calls.filter((c) => c.url.endsWith("/access_tokens")).map((c) => c.url)).toEqual([
      "https://api.github.com/app/installations/7/access_tokens",
      "https://api.github.com/app/installations/8/access_tokens",
    ]);
    expect(await installationToken(d, "7")).toBe(a);
    expect(await installationToken(d, "8")).toBe(b);
  });

  it("a token is re-minted once it nears expiry", async () => {
    const { w, admin, calls } = await setup();
    await configure(admin);
    const first = await installationToken(w.app.deps, "7");
    w.app.tick(3600_000);
    expect(await installationToken(w.app.deps, "7")).not.toBe(first);
    expect(calls.filter((c) => c.url.endsWith("/access_tokens"))).toHaveLength(2);
  });

  it("rotating the App config discards cached tokens", async () => {
    const { w, admin, calls } = await setup();
    await configure(admin);
    const first = await installationToken(w.app.deps, "7");
    await configure(admin, { webhook_secret: "whsec2" });
    expect(await installationToken(w.app.deps, "7")).not.toBe(first);
    expect(calls.filter((c) => c.url.endsWith("/access_tokens"))).toHaveLength(2);
  });

  it("no token is minted without a configured App", async () => {
    const { w, calls } = await setup();
    await expect(installationToken(w.app.deps, "424242")).rejects.toMatchObject({ status: 409 });
    expect(calls.filter((c) => c.url.endsWith("/access_tokens"))).toHaveLength(0);
  });
});

describe("github app security: webhook signatures", () => {
  const body = new TextEncoder().encode('{"ref":"refs/heads/main"}');

  it("accepts only a correct HMAC over the exact raw body", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    const good = hex(await hmacSha256("whsec", body));
    expect(await verifyAppWebhook(w.app.deps, new Headers({ "x-hub-signature-256": `sha256=${good}` }), body)).toBe(true);
    expect(await verifyAppWebhook(w.app.deps, new Headers({ "x-hub-signature-256": `sha256=${good}` }), new TextEncoder().encode('{"ref":"x"}'))).toBe(false);
  });

  it("rejects a wrong-prefix, short, uppercase, long or missing signature header", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    const good = hex(await hmacSha256("whsec", body));
    const headers = [
      new Headers(),
      new Headers({ "x-hub-signature-256": good }),
      new Headers({ "x-hub-signature-256": `sha1=${good}` }),
      new Headers({ "x-hub-signature-256": `sha256=${good.slice(0, 63)}` }),
      new Headers({ "x-hub-signature-256": `sha256=${good.toUpperCase()}` }),
      new Headers({ "x-hub-signature-256": `sha256=${good}00` }),
    ];
    for (const h of headers) expect(await verifyAppWebhook(w.app.deps, h, body)).toBe(false);
  });

  it("rejects every webhook when no secret is configured", async () => {
    const { w } = await setup();
    const sig = hex(await hmacSha256("whsec", body));
    expect(await verifyAppWebhook(w.app.deps, new Headers({ "x-hub-signature-256": `sha256=${sig}` }), body)).toBe(false);
  });

  it("a push with a bad signature to a link creates no delivery", async () => {
    const { w, admin } = await setup();
    await configure(admin);
    await bind(w, w.org.id, "7");
    const { hook } = await w.link({ token: undefined, installation_id: "7" });
    const payload = JSON.stringify({ ref: "refs/heads/main", after: SHA_NEW, deleted: false, repository: { full_name: "acme/hello", fork: false } });
    const res = await w.app.fetch(new Request(`http://localhost/api/hooks/git/${hook}`, {
      method: "POST",
      body: payload,
      headers: { "content-type": "application/json", "x-github-event": "push", "x-github-delivery": "d-1", "x-hub-signature-256": `sha256=${"0".repeat(64)}` },
    }));
    expect(res.status).toBe(404);
    expect(await delivery(w, SHA_NEW)).toBeNull();
  });
});
