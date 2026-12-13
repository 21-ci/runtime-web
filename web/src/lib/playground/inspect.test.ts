import coreUrl from "../../components/features/editor/fixtures/invalid-core.wasm.b64?raw";
import helloUrl from "../../components/features/editor/fixtures/hello.wasm.b64?raw";
import { describe, expect, it } from "vitest";

import { canUpload, inspectWasm, isIncomingHandler, isLinkedImport } from "./inspect";

// Components built by the runtime's own toolchain (the runtime repo's wasm fixtures), as base64 text.
const bytes = (b64: string) => Uint8Array.from(atob(b64.replace(/\s/g, "")), (ch) => ch.charCodeAt(0));
const COMPONENT = [0, 0x61, 0x73, 0x6d, 0x0d, 0, 0, 0];

// Small encoders for hand-built sections: unsigned LEB128, a length-prefixed name, a section.
const u32 = (n: number): number[] => {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
};
const text = (s: string) => [...new TextEncoder().encode(s)];
const name = (s: string) => [0, ...u32(s.length), ...text(s)];
const section = (id: number, ...body: number[]) => [id, ...u32(body.length), ...body];
// An import and an export are both a name, the sort of what they point to, and its index.
const imported = (s: string) => [...name(s), 5, ...u32(0)];
const exported = (s: string) => [...name(s), 5, ...u32(18)];

describe("inspectWasm", () => {
  it("accepts the runtime's sample component and lists what it imports", () => {
    const r = inspectWasm(bytes(helloUrl));
    expect(r.kind).toBe("component");
    expect(r.issues).toEqual([]);
    expect(canUpload(r)).toBe(true);
    expect(r.handler).toMatch(/^wasi:http\/incoming-handler@0\.2\.\d+$/);
    expect(r.imports).toContain("wasi:http/types@0.2.12");
    expect(r.imports!.length).toBeGreaterThan(4);
  });

  it("reports a core module instead of a component", () => {
    const r = inspectWasm(bytes(coreUrl));
    expect(r.kind).toBe("module");
    expect(r.issues).toEqual(["core_module"]);
    expect(canUpload(r)).toBe(false);
  });

  it("reports a file that is not WebAssembly at all", () => {
    expect(inspectWasm(new TextEncoder().encode("<html>not wasm</html>")).issues).toEqual(["not_wasm"]);
    expect(inspectWasm(new Uint8Array(3)).issues).toEqual(["not_wasm"]);
  });

  it("reads several exports and imports, with the marker after each", () => {
    const handler = "wasi:http/incoming-handler@0.2.3";
    const r = inspectWasm(
      new Uint8Array([
        ...COMPONENT,
        ...section(10, 2, ...imported("wasi:io/poll@0.2.6"), 0, ...imported("std:host/kv@0.1.0")),
        ...section(11, 2, ...exported(handler), 0, ...exported("wasi:http/outgoing-handler@0.2.3"), 0),
      ]),
    );
    expect(r.handler).toBe(handler);
    expect(r.imports).toEqual(["wasi:io/poll@0.2.6", "std:host/kv@0.1.0"]);
    expect(r.issues).toEqual([]);
  });

  it("says so when the sections cannot be read rather than guessing", () => {
    const unreadable = inspectWasm(new Uint8Array([...COMPONENT, ...section(11, 200, 1, 2, 3)]));
    expect(unreadable.handler).toBeNull();
    expect(unreadable.imports).toEqual([]);
    expect(unreadable.issues).toEqual([]);
    // A name given as an offset into the name section is left to the runtime.
    const mapped = inspectWasm(new Uint8Array([...COMPONENT, ...section(11, 1, 1, ...u32(0), 5, ...u32(18))]));
    expect(mapped.handler).toBeNull();
    expect(mapped.issues).toEqual([]);
  });

  it("flags a missing handler and imports the runtime does not link", () => {
    const r = inspectWasm(
      new Uint8Array([...COMPONENT, ...section(10, 2, ...imported("wasi:io/poll@0.2.6"), ...imported("example:other/api@0.1.0")), ...section(11, 1, ...exported("example:other/run@0.1.0"))]),
    );
    expect(r.handler).toBeNull();
    expect(r.badImports).toEqual(["example:other/api@0.1.0"]);
    expect(r.issues).toEqual(["no_handler", "bad_import"]);
    expect(isLinkedImport("std:host/kv@0.1.0")).toBe(true);
    expect(isLinkedImport("wasi:http/types@0.1.0")).toBe(false);
    expect(isIncomingHandler("wasi:http/incoming-handler@0.3.0")).toBe(false);
  });
});
