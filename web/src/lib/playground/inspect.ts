// Reads the top level of a WebAssembly component before it is uploaded, by the same rules the
// runtime applies at deploy: a component (not a core module) that exports `wasi:http/incoming-handler`
// at 0.2.x and imports only what the runtime links. It is a pre-flight read, not the check itself;
// the runtime validates the whole artifact and stays the authority.

/** The console's request limit for an upload; the runtime itself accepts larger components. */
export const MAX_WASM_UPLOAD = 10 << 20;

/** Packages the runtime links; anything else under a WASI namespace is refused at deploy. */
const LINKED_WASI = ["wasi:io", "wasi:clocks", "wasi:random", "wasi:cli", "wasi:http", "wasi:filesystem", "wasi:sockets"];
const OPERATOR = "std:host";

// Top-level section ids of a component, as the toolchains write them.
const IMPORT_SECTION = 10;
const EXPORT_SECTION = 11;

export type WasmKind = "component" | "module" | "other";
export type WasmIssue = "not_wasm" | "core_module" | "no_handler" | "bad_import";

export interface WasmReport {
  bytes: number;
  kind: WasmKind;
  /** The `wasi:http/incoming-handler@0.2.x` export, when there is one. */
  handler: string | null;
  /** Null when the sections could not be read: the file is left to the runtime to judge. */
  imports: string[] | null;
  /** Imports the runtime does not link. */
  badImports: string[];
  issues: WasmIssue[];
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

class Reader {
  pos = 0;
  constructor(private readonly b: Uint8Array) {}
  get left(): number {
    return this.b.length - this.pos;
  }
  byte(): number {
    if (this.pos >= this.b.length) throw new RangeError("eof");
    return this.b[this.pos++];
  }
  peekAt(offset: number): number {
    return this.b[this.pos + offset] ?? -1;
  }
  u32(): number {
    let n = 0;
    for (let shift = 0; ; shift += 7) {
      if (shift > 28) throw new RangeError("leb");
      const v = this.byte();
      n = (n | ((v & 0x7f) << shift)) >>> 0;
      if ((v & 0x80) === 0) return n;
    }
  }
  bytes(n: number): Uint8Array {
    if (n > this.left) throw new RangeError("eof");
    const out = this.b.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
}

/** A name is written inline before each entry. One given as an offset into the name section is not read. */
function name(r: Reader): string {
  if (r.byte() !== 0) throw new RangeError("mapped name");
  const n = r.u32();
  if (n > 65_536) throw new RangeError("name");
  return utf8.decode(r.bytes(n));
}

/** An entry may end with a declared marker: a zero byte that is not the start of the next name. */
function skipMarker(r: Reader): void {
  // A following name starts with its own tag (0 or 1); any other byte means the zero was the marker.
  if (r.peekAt(0) === 0 && (r.left === 1 || r.peekAt(1) <= 1)) r.byte();
}

/**
 * The names of the import or the export section; null when they cannot be read. Both list
 * entries the same way: a name, the sort of what it points to, and its index.
 */
function entryNames(payload: Uint8Array): string[] | null {
  const r = new Reader(payload);
  try {
    const out: string[] = [];
    const count = r.u32();
    for (let i = 0; i < count; i++) {
      out.push(name(r));
      r.byte();
      r.u32();
      skipMarker(r);
    }
    if (r.left !== 0) throw new RangeError("trailing");
    return out;
  } catch {
    return null;
  }
}

/** The entries of every section of one kind; null when any of them cannot be read. */
function namesOf(payloads: Uint8Array[]): string[] | null {
  const out: string[] = [];
  for (const p of payloads) {
    const names = entryNames(p);
    if (names === null) return null;
    out.push(...names);
  }
  return out;
}

export const splitInterface = (n: string): [pkg: string, iface: string, version: string | null] | null => {
  const at = n.indexOf("@");
  const path = at === -1 ? n : n.slice(0, at);
  const slash = path.indexOf("/");
  return slash === -1 ? null : [path.slice(0, slash), path.slice(slash + 1), at === -1 ? null : n.slice(at + 1)];
};

const wasi02 = (version: string | null): boolean => version === "0.2" || (version !== null && version.startsWith("0.2."));

export const isIncomingHandler = (n: string): boolean => {
  const s = splitInterface(n);
  return s !== null && s[0] === "wasi:http" && s[1] === "incoming-handler" && wasi02(s[2]);
};

export const isLinkedImport = (n: string): boolean => {
  const s = splitInterface(n);
  return s !== null && (s[0] === OPERATOR || (LINKED_WASI.includes(s[0]) && wasi02(s[2])));
};

export function inspectWasm(bytes: Uint8Array): WasmReport {
  const report: WasmReport = { bytes: bytes.length, kind: "other", handler: null, imports: null, badImports: [], issues: [] };
  if (bytes.length < 8 || bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) {
    report.issues = ["not_wasm"];
    return report;
  }
  // The version field is 1 for a core module and 0x0d for a component.
  const layer = bytes[4] | (bytes[5] << 8);
  report.kind = layer === 0x000d ? "component" : layer === 0x0001 ? "module" : "other";
  if (report.kind === "module") report.issues = ["core_module"];
  if (report.kind !== "component") return report;

  // A component may write several import and export sections; each lists its own entries.
  const imports: Uint8Array[] = [];
  const exports: Uint8Array[] = [];
  try {
    const r = new Reader(bytes);
    r.pos = 8;
    while (r.left > 0) {
      const id = r.byte();
      const payload = r.bytes(r.u32());
      if (id === IMPORT_SECTION) imports.push(payload);
      else if (id === EXPORT_SECTION) exports.push(payload);
    }
  } catch {
    return report;
  }
  const importNames = namesOf(imports);
  const exportNames = namesOf(exports);
  report.imports = importNames;
  // Without the exports there is nothing to judge the file on.
  if (exportNames === null) return report;
  report.handler = exportNames.find(isIncomingHandler) ?? null;
  if (!report.handler) report.issues = ["no_handler"];
  report.badImports = (importNames ?? []).filter((n) => !isLinkedImport(n));
  if (report.badImports.length) report.issues = [...report.issues, "bad_import"];
  return report;
}

/** True when nothing in the pre-flight read stands against an upload. */
export const canUpload = (r: WasmReport): boolean => r.issues.length === 0;
