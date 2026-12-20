import { createApp, type Deps } from "./app.ts";
import { blob } from "std:blob";
import { sdk } from "std:sdk";
import { assets } from "./gen/assets.ts";
import { runtimeStorage } from "./storage/runtime.ts";
import { loadConfig } from "./config.ts";
import { setGitTestOrigin } from "./git/provider.ts";
import { scheduled } from "./jobs.ts";
import { argon2Hasher } from "./auth/password.ts";
import { sdkRtCtl } from "./runtime/client.ts";
import { appLookup } from "./apps/service.ts";
import { remoteWasmBuild } from "./apps/wasm-build-remote.ts";
import { WASM_LANGUAGES } from "./apps/wasm-build.ts";
import { applyBootstrap } from "./setup/bootstrap.ts";

// Runtime entry (rt.json "entry"). Form B handler: `fetch` for HTTP, `scheduled`
// for the one-minute tick that runs background jobs (src/jobs.ts).
// loadConfig throws ConfigError on a bad env, so a misconfigured deploy fails at load.

const deps: Deps = {
  storage: runtimeStorage(),
  version: Deno.env.get("RTWEB_VERSION") ?? "dev",
  now: () => Date.now(),
  spa: { assets, blobs: blob, assetToken: () => Deno.env.get("RTWEB_ASSET_TOKEN") },
  config: loadConfig((n) => Deno.env.get(n)),
  hasher: argon2Hasher,
  rtctl: sdkRtCtl(sdk("rtctl")),
};
setGitTestOrigin(deps.config.gitTestOrigin ?? null);
deps.apps = appLookup(deps);
// RTWEB_WASM_BUILDER_URL/_TOKEN: the builder image (builder/Dockerfile) that compiles the WebAssembly templates.
const builderUrl = Deno.env.get("RTWEB_WASM_BUILDER_URL");
const builderToken = Deno.env.get("RTWEB_WASM_BUILDER_TOKEN");
if (builderUrl && builderToken) {
  deps.wasmBuild = remoteWasmBuild(builderUrl, builderToken);
  deps.wasmLanguages = WASM_LANGUAGES;
}
const app = createApp(deps);

// RTWEB_BOOTSTRAP_FILE: applied once on the first request, before it is served (a failed file is logged, not retried).
const bootstrapFile = Deno.env.get("RTWEB_BOOTSTRAP_FILE");
const bootstrapped: Promise<void> = bootstrapFile
  ? applyBootstrap(deps, bootstrapFile, {
      read: (p) => Deno.readTextFile(p),
      remove: (p) => Deno.remove(p),
      writeSecret: async (c) => {
        await Deno.writeTextFile("bootstrap-credentials", c, { mode: 0o600 });
        return "bootstrap-credentials";
      },
      log: (m) => console.log(m),
    }).then(
      () => undefined,
      (e: unknown) => console.error("bootstrap failed:", e instanceof Error ? e.message : String(e)),
    )
  : Promise.resolve();

export default {
  async fetch(req: Request, ctx: RtCtx): Promise<Response> {
    await bootstrapped;
    return app.fetch(req, { ...(ctx.client ? { clientIp: ctx.client.ip } : {}), waitUntil: (p) => ctx.waitUntil(p) });
  },
  scheduled(event: { payload?: unknown }): Promise<void> {
    return scheduled(deps, event?.payload);
  },
};
