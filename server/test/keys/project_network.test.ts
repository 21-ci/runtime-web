import { describe, expect, it } from "vitest";
import { testApp } from "../harness.ts";
import { fake, people, seedOrg } from "./helpers.ts";

async function setup() {
  const app = testApp();
  const org = await seedOrg(app);
  return { app, org, p: await people(app, org) };
}

describe("project network policy", () => {
  it("project admins may rename but not change TCP egress; org owners set, deny all, and inherit", async () => {
    const { app, org, p } = await setup();
    const url = `/api/orgs/${org.slug}/projects/shop`;
    await p.owner.call("POST", `/api/orgs/${org.slug}/projects`, { slug: "shop", egress: { tcp_ports: [5432] } });
    await app.deps.storage.db.run("INSERT INTO project_grants (org_id, user_id, project, role) VALUES (?, ?, 'shop', 'admin')", [org.orgId, p.memberId]);

    expect((await p.member.call("PATCH", url, { egress: { tcp_ports: [] } })).status).toBe(403);
    expect((await p.member.call("PATCH", url, { name: "Renamed" })).status).toBe(200);
    expect(((await (await p.owner.call("GET", url)).json()) as { egress: unknown }).egress).toEqual({ tcp_ports: [5432] });

    const deny = await p.owner.call("PATCH", url, { egress: { tcp_ports: [] } });
    expect(await deny.json()).toMatchObject({ egress: { tcp_ports: [] } });
    const inherit = await p.owner.call("PATCH", url, { egress: null });
    expect(await inherit.json()).toMatchObject({ egress: null });
    const keep = await p.owner.call("PATCH", url, { name: "Again" });
    expect(await keep.json()).toMatchObject({ egress: null, name: "Again" });
    expect((await p.admin.call("PATCH", url, { egress: { tcp_ports: [443] } })).status).toBe(200);
  });

  it("rejects invalid ports before the runtime sees them", async () => {
    const { org, p } = await setup();
    const base = `/api/orgs/${org.slug}/projects`;
    for (const egress of [{ tcp_ports: [0] }, { tcp_ports: [65536] }, { tcp_ports: [1.5] }, { tcp_ports: "80" }, {}, []]) {
      expect((await p.owner.call("PATCH", `${base}/default`, { egress })).status).toBe(422);
      expect((await p.owner.call("POST", base, { slug: "bad", egress })).status).toBe(422);
    }
  });
});

describe("org plan TCP ceiling", () => {
  it("is instance-admin only; merges into overrides; null removes only its key", async () => {
    const { app, org, p } = await setup();
    const f = fake(app);
    f.tenants.get(org.tenantId)!.overrides = { rps: 7 };
    const url = `/api/admin/orgs/${org.slug}/plan`;

    for (const who of [p.owner, p.member, p.outsider]) {
      expect((await who.call("GET", url)).status).toBe(403);
      expect((await who.call("PATCH", url, { egress_tcp_ports: [25] })).status).toBe(403);
    }
    expect(f.tenants.get(org.tenantId)!.overrides).toEqual({ rps: 7 });

    const set = await p.admin.call("PATCH", url, { egress_tcp_ports: [5432, 6379] });
    expect(await set.json()).toEqual({ egress_tcp_ports: [5432, 6379] });
    expect(f.tenants.get(org.tenantId)!.overrides).toEqual({ rps: 7, egress_tcp_ports: [5432, 6379] });
    expect(await (await p.admin.call("GET", url)).json()).toEqual({ egress_tcp_ports: [5432, 6379] });

    expect((await p.admin.call("PATCH", url, { egress_tcp_ports: [] })).status).toBe(200);
    expect(f.tenants.get(org.tenantId)!.overrides).toEqual({ rps: 7, egress_tcp_ports: [] });
    const inherit = await p.admin.call("PATCH", url, { egress_tcp_ports: null });
    expect(await inherit.json()).toEqual({ egress_tcp_ports: null });
    expect(f.tenants.get(org.tenantId)!.overrides).toEqual({ rps: 7 });

    expect((await p.admin.call("PATCH", url, { egress_tcp_ports: [0] })).status).toBe(422);
    expect((await p.admin.call("PATCH", url, {})).status).toBe(422);
  });
});
