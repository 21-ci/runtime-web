import { WasmBuildError, type WasmBuild } from "./wasm-build.ts";

/** Compiles through the builder image (standalone/wasm-builder.ts) at `url`: neither an embedded console nor a bare Node one has the non-JS toolchains. */
export function remoteWasmBuild(url: string, token: string, fetcher: typeof fetch = fetch): WasmBuild {
  const endpoint = `${url.replace(/\/+$/, "")}/v1/build`;
  return async (req) => {
    const res = await fetcher(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ language: req.language, files: req.files, ...(req.entry !== undefined ? { entry: req.entry } : {}) }),
      signal: AbortSignal.timeout(300_000),
    });
    if (res.status === 422 || res.status === 400) {
      const body = (await res.json().catch(() => ({}))) as { message?: string; logs?: string };
      throw new WasmBuildError(body.message ?? "the source does not build", body.logs ?? "");
    }
    if (!res.ok) throw new Error(`wasm builder: HTTP ${res.status}`);
    const body = (await res.json()) as { component: string; logs?: string };
    return { component: Uint8Array.from(atob(body.component), (ch) => ch.charCodeAt(0)), logs: body.logs ?? "" };
  };
}
