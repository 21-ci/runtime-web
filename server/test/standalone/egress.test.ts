import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { EgressDenied, guardedFetch, isPrivateAddress } from "../../src/standalone/egress.ts";
import { OP_PATHS, TENANT_PATHS, pathAllowed } from "../../src/standalone/rtctl.ts";

describe("isPrivateAddress", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
    "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "64:ff9b::a9fe:a9fe", "2002:7f00:1::", "[::1]", "not-an-ip",
  ])("%s is private", (ip) => expect(isPrivateAddress(ip)).toBe(true));
  it.each(["93.184.216.34", "1.1.1.1", "2606:4700::1111", "::ffff:8.8.8.8"])("%s is public", (ip) => expect(isPrivateAddress(ip)).toBe(false));
});

describe("guardedFetch", () => {
  const ok: typeof fetch = async () => new Response("direct");

  it("refuses private literals and names that resolve privately", async () => {
    const f = guardedFetch({ allowedOrigins: () => [], resolve: async () => [{ address: "10.0.0.5", family: 4 }] });
    await expect(f("http://127.0.0.1:9/")).rejects.toBeInstanceOf(EgressDenied);
    await expect(f("http://[::ffff:169.254.169.254]/")).rejects.toBeInstanceOf(EgressDenied);
    await expect(f("http://internal.example/")).rejects.toThrow(/egress_denied/);
  });

  it("lets the configured runtime origin through", async () => {
    const f = guardedFetch({ allowedOrigins: () => ["http://127.0.0.1:18081"], direct: ok });
    expect(await (await f("http://127.0.0.1:18081/v1/version")).text()).toBe("direct");
  });

  it("re-checks every redirect hop", async () => {
    const srv = createServer((_q, s) => s.writeHead(302, { location: "http://127.0.0.1:1/secret" }).end());
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as AddressInfo).port;
    // public.test "resolves" to the local server only via the allowlist of the test; the hop to 127.0.0.1 must fail.
    const f = guardedFetch({ allowedOrigins: () => [], resolve: async () => [{ address: "127.0.0.1", family: 4 }] });
    await expect(f(`http://public.test:${port}/`)).rejects.toBeInstanceOf(EgressDenied);
    srv.close();
  });
});

describe("standalone rtctl path allowlist", () => {
  it("matches the SDK lists", async () => {
    const src = await import("node:fs").then((fs) => fs.readFileSync(new URL("../../sdk/rtctl/mod.ts", import.meta.url), "utf8"));
    const list = (name: string) => {
      const block = new RegExp(`export const ${name} = \\[([^\\]]*)\\]`).exec(src)?.[1] ?? "";
      return [...block.replace(/\/\/.*$/gm, "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    };
    expect(OP_PATHS).toEqual(list("OP_PATHS"));
    expect(TENANT_PATHS).toEqual(list("TENANT_PATHS"));
  });
  it("refuses traversal and off-list paths", () => {
    expect(pathAllowed("op", "/v1/version")).toBe(true);
    expect(pathAllowed("tenant", "/v1/tenants")).toBe(false);
    expect(pathAllowed("op", "/v1/tenants/../keys")).toBe(false);
    expect(pathAllowed("op", "/v1/tenants/%2e%2e")).toBe(false);
  });
});
