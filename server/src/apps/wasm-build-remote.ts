import { WasmBuildError, type WasmBuild } from "./wasm-build.ts";

/** Compiles through a separate builder (standalone/wasm-builder.ts): the console embedded in the runtime has no ComponentizeJS. */
export function remoteWasmBuild(url: string, token: string, fetcher: typeof fetch = fetch): WasmBuild {
  return async (source) => {
    const res = await fetcher(url, {
      method: "POST",
      headers: { "Content-Type": "text/javascript", Authorization: `Bearer ${token}` },
      body: source,
      signal: AbortSignal.timeout(120_000),
    });
    if (res.status === 422) {
      const body = (await res.json().catch(() => ({}))) as { message?: string };
      throw new WasmBuildError(body.message ?? "the source does not build");
    }
    if (!res.ok) throw new Error(`wasm builder: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  };
}
