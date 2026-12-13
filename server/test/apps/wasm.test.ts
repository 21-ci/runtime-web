import { describe, expect, it } from "vitest";
import { APPS, errOf, world } from "./helpers.ts";
import { WasmBuildError } from "../../src/apps/wasm-build.ts";

const COMPONENT = new Uint8Array([0, 0x61, 0x73, 0x6d, 0x0d, 0, 1, 0]);

describe("wasm apps", () => {
  it("builds a JS template into a component, and lets the source be edited and saved", async () => {
    const sources: string[] = [];
    const w = await world({ wasmBuild: async (src) => (sources.push(src), COMPONENT) });
    const r = await w.admin.call("POST", APPS, { project: "default", environment: "production", slug: "w1", template: "wasm-js-hello" });
    expect(r.status).toBe(201);
    expect(sources).toHaveLength(1);
    const files = await (await w.admin.call("GET", `${APPS}/w1/files`)).json();
    expect(files.kind).toBe("wasm-js");
    expect(Object.keys(files.files)).toEqual(["app.js"]);
    const etag = (await w.admin.call("GET", `${APPS}/w1`)).headers.get("etag") ?? "";
    const save = await w.admin.call("PUT", `${APPS}/w1/files`, { entry: "app.js", files: { "app.js": "// edited" } }, { "if-match": etag });
    expect(save.status).toBeLessThan(300);
    expect(sources.at(-1)).toBe("// edited");
  });

  it("answers 422 build_failed with the compiler's message, and 501 when the console cannot build", async () => {
    const bad = await world({ wasmBuild: async () => { throw new WasmBuildError("syntax error"); } });
    const r = await bad.admin.call("POST", APPS, { project: "default", environment: "production", slug: "w2", template: "wasm-js-hello" });
    expect(r.status).toBe(422);
    expect((await errOf(r)).code).toBe("build_failed");
    const none = await world();
    const n = await none.admin.call("POST", APPS, { project: "default", environment: "production", slug: "w3", template: "wasm-js-hello" });
    expect(n.status).toBe(501);
    expect((await errOf(n)).code).toBe("wasm_build_unavailable");
  });
});
