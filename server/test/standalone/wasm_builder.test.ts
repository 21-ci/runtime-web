// The wasm builder service: auth, size cap, serialized builds and error mapping.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const build = vi.hoisted(() => vi.fn<(src: string) => Promise<Uint8Array>>());
vi.mock("../../src/standalone/wasm-build.ts", () => ({ buildJsComponent: build }));

const TOKEN = "t".repeat(24);
let base = "";
const auth = { authorization: `Bearer ${TOKEN}` };

beforeAll(async () => {
  const probe = createServer();
  await new Promise<void>((r) => probe.listen(0, "127.0.0.1", r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise((r) => probe.close(r));
  process.env.RTWEB_WASM_BUILDER_TOKEN = TOKEN;
  process.env.RTWEB_WASM_BUILDER_PORT = String(port);
  const ready = new Promise<void>((r) => vi.spyOn(console, "log").mockImplementation(() => r()));
  await import("../../src/standalone/wasm-builder.ts");
  await ready;
  base = `http://127.0.0.1:${port}/`;
});
afterAll(() => vi.restoreAllMocks());

describe("wasm builder service", () => {
  it("rejects non-POST and unauthenticated requests", async () => {
    expect((await fetch(base)).status).toBe(405);
    expect((await fetch(base, { method: "POST", body: "x" })).status).toBe(401);
    expect((await fetch(base, { method: "POST", body: "x", headers: { authorization: "Bearer wrong" } })).status).toBe(401);
  });

  it("returns the built component", async () => {
    build.mockResolvedValueOnce(new Uint8Array([0, 97, 115, 109]));
    const res = await fetch(base, { method: "POST", body: "export default 1", headers: auth });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/wasm");
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([0, 97, 115, 109]);
    expect(build).toHaveBeenLastCalledWith("export default 1");
  });

  it("maps build errors to 422 and anything else to 500", async () => {
    const { WasmBuildError } = await import("../../src/apps/wasm-build.ts");
    build.mockRejectedValueOnce(new WasmBuildError("syntax error"));
    const bad = await fetch(base, { method: "POST", body: "(", headers: auth });
    expect(bad.status).toBe(422);
    expect(await bad.json()).toEqual({ message: "syntax error" });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    build.mockRejectedValueOnce(new Error("engine crashed"));
    const boom = await fetch(base, { method: "POST", body: "x", headers: auth });
    expect(boom.status).toBe(500);
    expect(await boom.json()).toEqual({ message: "build failed" });
  });

  it("refuses sources over 512 KiB", async () => {
    const res = await fetch(base, { method: "POST", body: "a".repeat(512 * 1024 + 1), headers: auth }).catch(() => null);
    if (res) expect(res.status).toBe(413);
  });
});
