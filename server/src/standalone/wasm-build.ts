// JavaScript → WebAssembly component. ComponentizeJS embeds the StarlingMonkey engine and pre-initializes it with
// Wizer, which needs Node and tens of MB, not the sandbox an embedded console runs in: the builder image runs this
// in a child process per build (builder/build-js.ts), and the standalone console runs it in-process (localWasmBuild).

import { _setPreopens } from "@bytecodealliance/preview2-shim/filesystem";
import { fileURLToPath } from "node:url";
import type { WasmBuild } from "../apps/wasm-build.ts";
import { WasmBuildError } from "../apps/wasm-build.ts";

// world.wit exports wasi:http/incoming-handler, the one thing the runtime requires of a wasm app; deps/ are the
// vendored wasi:{http,io,clocks} packages at the version the pinned engine speaks.
const WIT = fileURLToPath(new URL("../../wit", import.meta.url));

export async function buildJsComponent(source: string): Promise<Uint8Array> {
  // The WIT splicer reads through the WASI filesystem shim, which has no preopens until the host gives it some.
  _setPreopens({ "/": "/" } as never);
  const { componentize } = await import("@bytecodealliance/componentize-js");
  try {
    // sourcePath is optional at runtime (the source is written to a temp dir) but required by the typings.
    const { component } = await componentize(source, { witPath: WIT, worldName: "hello", disableFeatures: ["stdio"] } as never);
    return component;
  } catch (e) {
    throw new WasmBuildError(e instanceof Error ? e.message : String(e));
  }
}

/** The standalone console's own build: JavaScript only, in this process. Other languages need the builder image. */
export const localWasmBuild: WasmBuild = async (req) => {
  if (req.language !== "js") throw new WasmBuildError(`${req.language} components need the builder image`);
  const entry = req.entry ?? "app.js";
  const source = req.files[entry];
  if (source === undefined) throw new WasmBuildError(`${entry} is missing`);
  return { component: await buildJsComponent(source), logs: "" };
};
