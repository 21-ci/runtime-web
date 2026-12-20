/** Languages a component can be built from; the builder (standalone/wasm-builder.ts) has one recipe per language. */
export const WASM_LANGUAGES = ["js", "python", "rust", "c", "cpp", "go"] as const;
export type WasmLanguage = (typeof WASM_LANGUAGES)[number];

export function isWasmLanguage(v: unknown): v is WasmLanguage {
  return typeof v === "string" && (WASM_LANGUAGES as readonly string[]).includes(v);
}

/** A project to compile: its files by relative path, and the file the build starts from (the language's default when absent). */
export interface WasmBuildRequest {
  language: WasmLanguage;
  files: Record<string, string>;
  entry?: string | undefined;
}

export interface WasmBuildResult {
  /** A WASI 0.2 component exporting wasi:http/incoming-handler. */
  component: Uint8Array;
  /** The toolchain's output, for the editor's build panel. */
  logs: string;
}

/** Compiles a project into a WebAssembly component; Deps.wasmBuild is the standalone console's local JS build or the remote builder. */
export type WasmBuild = (req: WasmBuildRequest) => Promise<WasmBuildResult>;

/** The source is wrong (syntax error, bad imports), as opposed to the build being unavailable. `logs` is the toolchain's output. */
export class WasmBuildError extends Error {
  readonly logs: string;
  constructor(message: string, logs = "") {
    super(message);
    this.logs = logs;
  }
}
