// guardedFetch's transport: connect-time address check, redirects, bodies, hop limits.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { syncBuiltinESMExports } from "node:module";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { EgressDenied, guardedFetch } from "../../src/standalone/egress.ts";

let port = 0;
let server: http.Server;
let lastLookup: unknown;
const seen: { method: string; url: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
const PUBLIC = [{ address: "93.184.216.34", family: 4 }];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString() });
      const u = req.url ?? "";
      if (u === "/a") return void res.writeHead(302, { location: "/b" }).end();
      if (u === "/post") return void res.writeHead(303, { location: "/b" }).end();
      if (u === "/loop") return void res.writeHead(302, { location: "/loop" }).end();
      if (u === "/empty") return void res.writeHead(204).end();
      res.writeHead(200, { "content-type": "text/plain", "set-cookie": ["a=1", "b=2"] }).end(`ok ${req.method}`);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
  // Public-looking names are connected to the local server: only the destination differs, the guard code is real.
  const real = http.request;
  vi.spyOn(http, "request").mockImplementation(((opts: http.RequestOptions, cb: (r: http.IncomingMessage) => void) => {
    lastLookup = opts.lookup;
    return real({ ...opts, hostname: "127.0.0.1", port, lookup: undefined }, cb);
  }) as typeof http.request);
  syncBuiltinESMExports();
});
afterAll(async () => {
  vi.restoreAllMocks();
  syncBuiltinESMExports();
  await new Promise((r) => server.close(r));
});

const guard = () => guardedFetch({ allowedOrigins: () => [], resolve: async () => PUBLIC });

describe("guardedFetch transport", () => {
  it("returns status, body and repeated headers of a public destination", async () => {
    const res = await guard()("http://pub.test/x");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("ok GET");
    expect(res.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(seen.at(-1)?.headers["accept-encoding"]).toBe("identity");
  });

  it("sends request bodies and answers null-body statuses without one", async () => {
    const res = await guard()("http://pub.test/echo", { method: "POST", body: "payload" });
    expect(await res.text()).toBe("ok POST");
    expect(seen.at(-1)).toMatchObject({ method: "POST", body: "payload", headers: { "content-length": "7" } });
    const empty = await guard()("http://pub.test/empty");
    expect(empty.status).toBe(204);
    expect(empty.body).toBeNull();
    expect((await guard()("http://pub.test/x", { method: "HEAD" })).body).toBeNull();
  });

  it("follows redirects, turning a 303 into a GET and dropping credentials across origins", async () => {
    const res = await guard()("http://pub.test/post", { method: "POST", body: "p", headers: { authorization: "Bearer s", "content-type": "text/plain" } });
    expect(await res.text()).toBe("ok GET");
    expect(seen.at(-1)).toMatchObject({ method: "GET", url: "/b", body: "" });
    expect(seen.at(-1)?.headers["content-type"]).toBeUndefined();
    expect(await (await guard()("http://pub.test/a")).text()).toBe("ok GET");
  });

  it("honors redirect: manual and error, and stops redirect loops", async () => {
    expect((await guard()("http://pub.test/a", { redirect: "manual" })).status).toBe(302);
    await expect(guard()("http://pub.test/a", { redirect: "error" })).rejects.toThrow(/redirect refused/);
    await expect(guard()("http://pub.test/loop")).rejects.toThrow(/too many redirects/);
  });

  it("checks the addresses at connect time", async () => {
    await guard()("http://pub.test/x");
    const lookup = lastLookup as (h: string, o: { all?: boolean }, cb: (e: Error | null, a: unknown, f?: number) => void) => void;
    const run = (resolve: () => Promise<{ address: string; family: number }[]>, all: boolean) => {
      const f = guardedFetch({ allowedOrigins: () => [], resolve });
      return f("http://pub.test/x").then(() => new Promise<{ e: Error | null; a: unknown }>((r) => (lastLookup as typeof lookup)("pub.test", { all }, (e, a) => r({ e, a }))));
    };
    expect((await run(async () => PUBLIC, true)).a).toEqual(PUBLIC);
    expect((await run(async () => PUBLIC, false)).a).toBe("93.184.216.34");
    expect((await run(async () => [{ address: "10.0.0.1", family: 4 }], false)).e).toBeInstanceOf(EgressDenied);
    expect((await run(async () => [], false)).e).toBeInstanceOf(EgressDenied);
    // a resolver that starts failing after the pre-check surfaces its error
    let n = 0; 
    const flaky = async () => { if (n++ >= 0) throw new Error("dns down"); return PUBLIC; };
    expect((await run(flaky, false)).e?.message).toBe("dns down");
  });

  it("refuses non-http schemes", async () => {
    await expect(guard()("ftp://pub.test/x")).rejects.toBeInstanceOf(EgressDenied);
  });
});
