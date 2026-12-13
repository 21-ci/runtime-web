/** Compiles one JS source into a WebAssembly component; the standalone console supplies it (Deps.wasmBuild). */
export type WasmBuild = (source: string) => Promise<Uint8Array>;

/** The source is wrong (syntax error, bad imports), as opposed to the build being unavailable. */
export class WasmBuildError extends Error {}
