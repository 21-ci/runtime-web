// JavaScript → WebAssembly component for the console's WASM editor. Only the standalone (Node) console can
// do this: ComponentizeJS embeds the StarlingMonkey engine and pre-initializes it with Wizer, which needs
// Node and tens of MB, not the sandbox an embedded console runs in. Rust is not built here (it needs cargo).

import { _setPreopens } from "@bytecodealliance/preview2-shim/filesystem";
import { fileURLToPath } from "node:url";
import type { WasmBuild } from "../apps/wasm-build.ts";
import { WasmBuildError } from "../apps/wasm-build.ts";

// world.wit exports wasi:http/incoming-handler, the one thing the runtime requires of a wasm app; deps/ are the
// vendored wasi:{http,io,clocks} packages at the version the pinned engine speaks.
const WIT = fileURLToPath(new URL("../../wit", import.meta.url));

export const buildJsComponent: WasmBuild = async (source) => {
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
};
