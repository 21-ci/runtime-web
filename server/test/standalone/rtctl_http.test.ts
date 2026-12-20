import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { callControl, httpRtCtl } from "../../src/standalone/rtctl.ts";

interface Seen { method: string; url: string; headers: IncomingMessage["headers"]; body: string }
const servers: { close(): void }[] = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function runtime(respond: (s: Seen) => { status: number; headers?: Record<string, string>; body?: string | Buffer }) {
  const seen: Seen[] = [];
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const s = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      seen.push(s);
      const r = respond(s);
      res.writeHead(r.status, r.headers).end(r.body);
    });
  });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  servers.push(srv);
  return { url: `http://127.0.0.1:${(srv.address() as AddressInfo).port}`, seen };
}

describe("callControl", () => {
  it("sends bearer auth, allowlisted headers, query and a JSON body; parses JSON", async () => {
    const rt = await runtime(() => ({ status: 200, headers: { "content-type": "application/json" }, body: '{"ok":1}' }));
    const out = await callControl(rt, "SECRET", {
      method: "POST", path: "/v1/services", query: { a: "1", flag: true, off: false, empty: "" },
      headers: { "If-Match": '"e"', "x-evil": "1" }, body: { n: 1 },
    });
    expect(out).toMatchObject({ status: 200, body: { ok: 1 } });
    const s = rt.seen[0];
    expect(s?.url).toBe("/v1/services?a=1&flag=1");
    expect(s?.headers.authorization).toBe("Bearer SECRET");
    expect(s?.headers["if-match"]).toBe('"e"');
    expect(s?.headers["x-evil"]).toBeUndefined();
    expect(s?.headers["content-type"]).toBe("application/json");
    expect(s?.body).toBe('{"n":1}');
  });

  it("decodes base64 request bodies and returns binary responses as base64", async () => {
    const rt = await runtime(() => ({ status: 200, headers: { "content-type": "application/octet-stream" }, body: Buffer.from([0, 1, 2]) }));
    const out = await callControl(rt, "k", { method: "PUT", path: "/v1/x", body: Buffer.from("hi").toString("base64"), contentType: "application/zip; base64" });
    expect(out.encoding).toBe("base64");
    expect(out.body).toBe(Buffer.from([0, 1, 2]).toString("base64"));
    expect(rt.seen[0]?.body).toBe("hi");
    expect(rt.seen[0]?.headers["content-type"]).toBe("application/zip");
  });

  it("refuses redirects and reports unreachable runtimes", async () => {
    const rt = await runtime(() => ({ status: 302, headers: { location: "http://127.0.0.1:1/" } }));
    await expect(callControl(rt, "k", { method: "GET", path: "/v1/version" })).rejects.toThrow(/redirect \(302\); refused/);
    await expect(callControl({ url: "http://127.0.0.1:1" }, "k", { method: "GET", path: "/v1/version" })).rejects.toThrow(/unreachable/);
  });
});

describe("httpRtCtl", () => {
  it("uses the operator token for op and the tenant key for tenant, enforcing the path policy", async () => {
    const rt = await runtime(() => ({ status: 204 }));
    const ctl = httpRtCtl(async () => ({ url: rt.url, token: "OPTOKEN" }));
    expect((await ctl.op({ method: "GET", path: "/v1/version" })).body).toBeNull();
    await ctl.tenant("rtk_abcdefgh1234", { method: "GET", path: "/v1/services" });
    expect(rt.seen.map((s) => s.headers.authorization)).toEqual(["Bearer OPTOKEN", "Bearer rtk_abcdefgh1234"]);
    await expect(ctl.op({ method: "GET", path: "/v1/services" })).rejects.toMatchObject({ code: "binding_denied" });
    await expect(ctl.tenant("bad", { method: "GET", path: "/v1/services" })).rejects.toMatchObject({ code: "validation_failed" });
    expect(rt.seen).toHaveLength(2);
  });

  it("answers unavailable while no runtime is connected", async () => {
    const ctl = httpRtCtl(async () => null);
    await expect(ctl.op({ method: "GET", path: "/v1/version" })).rejects.toThrow(/no runtime connected/);
  });
});
