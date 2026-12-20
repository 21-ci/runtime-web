/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";

// sdk/rtctl/mod.ts runs in the runtime; stub its std modules for Node.
const kvStore = new Map<string, unknown>();
const fetched: { binding: string; req: Request }[] = [];
let respond: (b: string, r: Request) => Response = () => new Response("{}", { headers: { "content-type": "application/json" } });
let defined: { methods: Record<string, (a: unknown, ctx: unknown) => Promise<unknown>> };

vi.mock("std:sdk/server", () => ({ defineSdk: (d: typeof defined) => ((defined = d), d) }));
vi.mock("std:platform", () => ({
  platform: { fetch: async (b: string, r: Request) => (fetched.push({ binding: b, req: r }), respond(b, r)) },
}));
vi.mock("std:kv", () => ({
  kv: {
    get: async (k: string) => kvStore.get(k) ?? null,
    set: async (k: string, v: unknown) => void kvStore.set(k, v),
    delete: async (k: string) => kvStore.delete(k),
  },
}));

const TEN = "ten_rtweb";
(globalThis as { Deno?: unknown }).Deno = { env: { get: (n: string) => (n === "RTWEB_TENANT_ID" ? TEN : undefined) } };
const mod = await import("../../sdk/rtctl/mod.ts");
const ctx = (tenant = TEN, slug: string | null = "rtweb") => ({ caller: { tenant, project: null, environment: null, service: { id: "svc_1", slug } } });
const m = () => defined.methods;

beforeEach(() => {
  kvStore.clear();
  fetched.length = 0;
  respond = () => new Response('{"ok":true}', { headers: { "content-type": "application/json" } });
});

describe("rtctl SDK", () => {
  it("refuses callers other than tenant runtime-web service rtweb", async () => {
    await expect(m().op!({ method: "GET", path: "/v1/version" }, ctx("ten_other"))).rejects.toMatchObject({ code: "forbidden" });
    await expect(m().op!({ method: "GET", path: "/v1/version" }, ctx(TEN, "other"))).rejects.toMatchObject({ code: "forbidden" });
    await expect(m().put!({ id: "a", index: 0, data: "x" }, ctx("ten_other"))).rejects.toMatchObject({ code: "forbidden" });
    expect(() => mod.checkCaller(ctx().caller, "__RTWEB_TENANT_ID__")).toThrow();
    expect(fetched).toEqual([]);
  });

  it("accepts the tenant install.mjs bakes in (the placeholder replace must not also disarm the guard)", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const src = readFileSync(new URL("../../sdk/rtctl/mod.ts", import.meta.url), "utf8");
    const file = join(mkdtempSync(join(tmpdir(), "rtctl-")), "mod.ts");
    writeFileSync(file, src.replaceAll("__RTWEB_TENANT_ID__", "ten_baked"));
    const baked = (await import(/* @vite-ignore */ file)) as typeof mod;
    expect(baked.checkCaller(ctx("ten_baked").caller, "ten_baked").tenant).toBe("ten_baked");
    expect(() => baked.checkCaller(ctx("ten_other").caller, "ten_baked")).toThrow();
  });

  it("node paths are listed one by one: no archive, no single backup", () => {
    const node = ["status", "config", "cache", "scheduler", "drain", "engines", "engines/deno", "engines/wasm", "series", "stats", "events", "backups", "backups/status"];
    for (const n of node) expect(mod.pathAllowed("op", `/v1/node/${n}`), n).toBe(true);
    for (const n of ["backups/bkp_1/archive", "backups/bkp_1", "backups/x/y", "engines/other", "engines/deno/x", "other"]) expect(mod.pathAllowed("op", `/v1/node/${n}`), n).toBe(false);
    expect(mod.OP_PATHS.filter((p) => p.startsWith("/v1/node/")).sort()).toEqual(node.map((n) => `/v1/node/${n}`).sort());
  });

  it("path allow-list per binding", () => {
    const yes: [string, string][] = [
      ["op", "/v1/tenants"], ["op", "/v1/tenants/ten_1/keys/key_1"], ["op", "/v1/node/status"], ["op", "/v1/version"],
      ["op", "/v1/services/svc_1/hosts/a.example.com"], ["tenant", "/v1/services/svc_1/schedules/once"],
      ["tenant", "/v1/keys"], ["tenant", "/v1/tenants/ten_1/usage"], ["tenant", "/v1/projects/web/environments"],
    ];
    const no: [string, string][] = [
      ["op", "/v1/services"], ["op", "/v1/sdks"], ["op", "/v1/sdk-grants"], ["tenant", "/v1/tenants"], ["tenant", "/v1/node/status"],
      ["tenant", "/v1/services/../tenants"], ["tenant", "/v1/services/%2e%2e/tenants"], ["tenant", "/v1/services/%252e"],
      ["tenant", "/v1//services"], ["tenant", "/v1/services/a\\b"], ["tenant", "/v1/services?x=1"], ["op", "/v1/tenants/"],
      ["tenant", "/v1/services/a%0a"],
    ];
    for (const [s, p] of yes) expect(mod.pathAllowed(s as "op", p), p).toBe(true);
    for (const [s, p] of no) expect(mod.pathAllowed(s as "op", p), p).toBe(false);
  });

  it("op uses rtctl-op; tenant uses rtctl-tenant with x-rtweb-key; only safe headers forwarded", async () => {
    const r1 = (await m().op!({ method: "GET", path: "/v1/node/status", headers: { authorization: "x", "x-rt-tenant": "t", accept: "application/json" } }, ctx())) as { status: number; body: string };
    expect([r1.status, r1.body]).toEqual([200, '{"ok":true}']);
    expect(fetched[0]!.binding).toBe("rtctl-op");
    expect(fetched[0]!.req.headers.get("authorization")).toBeNull();
    expect(fetched[0]!.req.headers.get("x-rt-tenant")).toBeNull();
    expect(fetched[0]!.req.headers.get("accept")).toBe("application/json");
    await m().tenant!({ method: "PATCH", path: "/v1/services/svc_1", query: { a: "1" }, headers: { "if-match": '"2"' }, body: '{"name":"x"}', contentType: "application/json", key: "rtk_key_test" }, ctx());
    const r = fetched[1]!.req;
    expect([fetched[1]!.binding, r.method, new URL(r.url).pathname + new URL(r.url).search]).toEqual(["rtctl-tenant", "PATCH", "/v1/services/svc_1?a=1"]);
    expect([r.headers.get("x-rtweb-key"), r.headers.get("if-match"), r.headers.get("content-type")]).toEqual(["rtk_key_test", '"2"', "application/json"]);
    expect(await r.text()).toBe('{"name":"x"}');
  });

  it("forwards Idempotency-Key, so a retried git deploy is not a second build", async () => {
    await m().tenant!({ method: "POST", path: "/v1/services/s/versions/from-url", headers: { "idempotency-key": "abc" }, key: "rtk_key_test" }, ctx());
    expect(fetched[0]!.req.headers.get("idempotency-key")).toBe("abc");
  });

  it("forwards Range and If-Range and allows HEAD for the data export", async () => {
    await m().tenant!({ method: "GET", path: "/v1/services/s/data/export", headers: { range: "bytes=5-9", "if-range": '"snap"' }, key: "rtk_key_test" }, ctx());
    expect([fetched[0]!.req.headers.get("range"), fetched[0]!.req.headers.get("if-range")]).toEqual(["bytes=5-9", '"snap"']);
    respond = () => new Response(null, { headers: { "x-rt-size-hint": "42", "content-type": "application/vnd.sqlite3" } });
    const r = (await m().tenant!({ method: "HEAD", path: "/v1/services/s/data/export", key: "rtk_key_test" }, ctx())) as { status: number; headers: Record<string, string> };
    expect(fetched[1]!.req.method).toBe("HEAD");
    expect([r.status, r.headers["x-rt-size-hint"]]).toEqual([200, "42"]);
  });

  it("validates method and tenant key", async () => {
    await expect(m().op!({ method: "TRACE", path: "/v1/version" }, ctx())).rejects.toMatchObject({ code: "validation_failed" });
    await expect(m().tenant!({ method: "GET", path: "/v1/me" }, ctx())).rejects.toMatchObject({ code: "validation_failed" });
    await expect(m().op!({ method: "GET", path: "/v1/sdks" }, ctx())).rejects.toMatchObject({ code: "path_denied" });
  });

  it("binding refusals resolve as responses carrying x-rt-reason", async () => {
    respond = () => new Response("binding_denied", { status: 403, headers: { "content-type": "text/plain", "x-rt-reason": "binding_denied" } });
    const r = (await m().op!({ method: "GET", path: "/v1/version" }, ctx())) as { status: number; headers: Record<string, string> };
    expect([r.status, r.headers["x-rt-reason"]]).toEqual([403, "binding_denied"]);
  });

  it("chunks request bodies (put + bodyRef) and responses over the limit (chunked + get)", async () => {
    const big = "y".repeat(mod.CHUNK * 2 + 10);
    for (let i = 0; i < 3; i++) await m().put!({ id: "abc", index: i, data: big.slice(i * mod.CHUNK, (i + 1) * mod.CHUNK) }, ctx());
    await expect(m().put!({ id: "abc", index: 0, data: "z".repeat(mod.CHUNK + 1) }, ctx())).rejects.toMatchObject({ code: "validation_failed" });
    await expect(m().put!({ id: "../x", index: 0, data: "" }, ctx())).rejects.toMatchObject({ code: "validation_failed" });
    respond = () => new Response(big, { headers: { "content-type": "application/typescript" } });
    const r = (await m().tenant!({ method: "POST", path: "/v1/services/s/versions", bodyRef: { id: "abc", parts: 3 }, contentType: "application/typescript", key: "rtk_key_test" }, ctx())) as { chunked: { id: string; parts: number }; body?: string };
    expect(await fetched[0]!.req.text()).toBe(big);
    expect(r.body).toBeUndefined();
    expect(r.chunked.parts).toBe(3);
    const parts: string[] = [];
    for (let i = 0; i < 3; i++) parts.push(((await m().get!({ id: r.chunked.id, index: i }, ctx())) as { data: string }).data);
    expect(parts.join("")).toBe(big);
    // chunks are keyed by caller tenant and single-use
    await expect(m().get!({ id: r.chunked.id, index: 0 }, ctx())).rejects.toMatchObject({ code: "chunk_missing" });
    await expect(m().tenant!({ method: "POST", path: "/v1/services/s/versions", bodyRef: { id: "abc", parts: 3 }, key: "rtk_key_test" }, ctx())).rejects.toMatchObject({ code: "chunk_missing" });
  });

  it("binary responses are base64", async () => {
    respond = () => new Response(new Uint8Array([0, 255, 1]), { headers: { "content-type": "application/vnd.sqlite3" } });
    const r = (await m().tenant!({ method: "GET", path: "/v1/services/s/data/export", key: "rtk_key_test" }, ctx())) as { body: string; encoding: string };
    expect([r.body, r.encoding]).toEqual(["AP8B", "base64"]);
  });
});

describe("allow-lists match deploy/rt.rtweb.toml bindings", () => {
  // Single source check: the SDK path lists must equal the runtime binding allow-lists.
  const toml = readFileSync(new URL("../../../deploy/rt.rtweb.toml", import.meta.url), "utf8");
  const binding = (name: string, key: string): string[] => {
    const block = toml.split("[[binding]]").find((b) => new RegExp(`^\\s*name\\s*=\\s*"${name}"`, "m").test(b));
    const m = block?.match(new RegExp(`^\\s*${key}\\s*=\\s*\\[([^\\]]*)\\]`, "m"));
    if (!m) throw new Error(`rt.rtweb.toml: ${name}.${key} missing`);
    return [...(m[1] ?? "").matchAll(/"([^"]*)"/g)].map((x) => x[1] as string);
  };

  it("rtctl-op paths == OP_PATHS", () => {
    expect([...mod.OP_PATHS].sort()).toEqual(binding("rtctl-op", "allowed_paths").sort());
  });

  it("rtctl-tenant allows HEAD (the export size hint)", () => {
    expect(binding("rtctl-tenant", "allowed_methods")).toContain("HEAD");
  });

  it("rtctl-tenant paths == TENANT_PATHS", () => {
    expect([...mod.TENANT_PATHS].sort()).toEqual(binding("rtctl-tenant", "allowed_paths").sort());
  });
});
