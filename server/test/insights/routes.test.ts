import { describe, expect, it } from "vitest";
import { world } from "../apps/helpers.ts";

// Smoke of the read routes through the real router, auth and database of the test world.
describe("insights routes", () => {
  it("serve graph, metrics and security for a member and refuse anonymous callers", async () => {
    const w = await world();
    for (const path of ["graph", "metrics", "security"]) {
      const res = await w.admin.call("GET", `/api/orgs/acme/${path}`);
      expect(res.status, path).toBe(200);
      expect(await res.json(), path).toBeTypeOf("object");
    }
    const anon = await w.app.call("GET", "/api/orgs/acme/graph", { headers: {} });
    expect(anon.status).toBe(401);
    const list = await w.admin.call("GET", "/api/orgs/acme/mcp/connections");
    expect(list.status).toBe(200);
  });
});
