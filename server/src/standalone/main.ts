// Standalone entry: the console as an ordinary Node (>= 22.13) web service that drives a 21 Cloud Runtime
// over its control API, instead of running as an App on that runtime (src/main.ts).
//
//   node --experimental-transform-types src/standalone/main.ts      (npm run start:standalone)
//
// What the runtime provides in embedded mode is supplied here: SQL/KV (node:sqlite file), blobs (disk), the
// one-minute job tick (timer + lease row), the operator binding (HTTP + sealed token), egress policy
// (guardedFetch) and the console assets (web/dist). Configuration is the RTWEB_* environment of the embedded
// mode plus the variables read below; secrets also accept a *_FILE variant.

import { mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { BlockList, isIP } from "node:net";
import { randomBytes, randomUUID } from "node:crypto";
import { RESTART_EXIT_CODE } from "../updates/apply.ts";
import { compareVersions } from "../updates/version.ts";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createApp, type Deps } from "../app.ts";
import { argon2Hasher } from "../auth/password.ts";
import { appLookup } from "../apps/service.ts";
import { loadConfig } from "../config.ts";
import { setGitTestOrigin } from "../git/provider.ts";
import { scheduled } from "../jobs.ts";
import { normalizeRuntimeUrl, standaloneConnector } from "./connection.ts";
import { remoteWasmBuild } from "../apps/wasm-build-remote.ts";
import { WASM_LANGUAGES } from "../apps/wasm-build.ts";
import { localWasmBuild } from "./wasm-build.ts";
import { guardedFetch } from "./egress.ts";
import { diskAssets, diskBlobs } from "./files.ts";
import { httpRtCtl } from "./rtctl.ts";
import { sqliteStorage } from "./storage.ts";
import { applyBootstrap } from "../setup/bootstrap.ts";

const MAX_BODY = 64 * 1024 * 1024;
const TICK_MS = 60_000;
const env = (n: string) => process.env[n] || undefined;

/** NAME, else the trimmed contents of the file NAME_FILE points to. */
async function secret(name: string): Promise<string | undefined> {
  const file = env(`${name}_FILE`);
  if (env(name) && file) throw new Error(`${name} and ${name}_FILE are both set; keep one`);
  return file ? (await readFile(file, "utf8")).trim() : env(name);
}

/** Value of `file` under the data dir, created with `make()` (mode 0600) the first time. */
async function persisted(file: string, make: () => string): Promise<{ value: string; created: boolean }> {
  try {
    return { value: (await readFile(file, "utf8")).trim(), created: false };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  }
  const value = make();
  await writeFile(file, `${value}\n`, { mode: 0o600, flag: "wx" });
  return { value, created: true };
}

function trustedProxies(raw: string | undefined): BlockList {
  const list = new BlockList();
  for (const item of (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const [ip = "", bits] = item.split("/");
    const family = isIP(ip);
    if (!family) throw new Error(`RTWEB_TRUSTED_PROXIES: ${item} is not an IP or CIDR`);
    const type = family === 4 ? "ipv4" : "ipv6";
    if (bits === undefined) list.addAddress(ip, type);
    else list.addSubnet(ip, Number(bits), type);
  }
  return list;
}

const check = (list: BlockList, ip: string) => {
  const v = ip.replace(/^::ffff:(?=\d+\.)/, "");
  const family = isIP(v);
  return family !== 0 && list.check(v, family === 4 ? "ipv4" : "ipv6");
};

/** The peer address, or with a trusted proxy in front the rightmost X-Forwarded-For hop it did not add itself. */
function clientIp(req: IncomingMessage, proxies: BlockList): string | undefined {
  const peer = req.socket.remoteAddress?.replace(/^::ffff:(?=\d+\.)/, "");
  if (!peer || !check(proxies, peer)) return peer;
  const hops = String(req.headers["x-forwarded-for"] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  for (let i = hops.length - 1; i >= 0; i--) {
    const hop = hops[i] as string;
    if (!isIP(hop)) return peer;
    if (!check(proxies, hop)) return hop;
  }
  return hops[0] ?? peer;
}

/**
 * Installs a release the console staged before exiting with 75: the tarball is checked against the sha256 recorded
 * at staging, unpacked next to the running release (install.sh layout: <prefix>/<version>, <prefix>/current -> it)
 * and the process exits 75 again so the supervisor starts the new one. Any failure keeps this version running.
 */
async function installStaged(here: string, dataDir: string): Promise<void> {
  const dir = join(dataDir, "updates");
  const marker = join(dir, "staged.json");
  let raw: string;
  try {
    raw = await readFile(marker, "utf8");
  } catch {
    return; // nothing staged
  }
  try {
    const st = JSON.parse(raw) as { version?: unknown; file?: unknown; sha256?: unknown };
    const { version, file, sha256 } = st;
    if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("bad version in staged.json");
    if (file !== `runtime-web-${version}.tar.gz`) throw new Error("bad file in staged.json");
    if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) throw new Error("bad sha256 in staged.json");
    const running = env("RTWEB_VERSION") ?? "dev";
    if ((compareVersions(version, running) ?? 1) <= 0) throw new Error(`staged ${version} is not newer than running ${running}`);
    const tarball = join(dir, file);
    if (createHash("sha256").update(await readFile(tarball)).digest("hex") !== sha256) throw new Error("staged tarball sha256 mismatch");
    const current = resolve(here, "../../.."); // <prefix>/<running version>
    const prefix = dirname(current);
    const dest = join(prefix, version);
    await rm(`${dest}.new`, { recursive: true, force: true });
    await mkdir(`${dest}.new`, { recursive: true, mode: 0o755 });
    await new Promise<void>((ok, fail) =>
      execFile("tar", ["-xzf", tarball, "-C", `${dest}.new`, "--strip-components=1", "--no-same-owner"], (e) => (e ? fail(e) : ok())),
    );
    await rm(dest, { recursive: true, force: true });
    await rename(`${dest}.new`, dest);
    await rm(join(prefix, "current.new"), { force: true });
    await symlink(dest, join(prefix, "current.new"));
    await rename(join(prefix, "current.new"), join(prefix, "current"));
    console.log(`installed staged release ${version} to ${dest}; restarting`);
    await rm(marker, { force: true });
    await rm(tarball, { force: true });
    process.exit(RESTART_EXIT_CODE);
  } catch (e) {
    console.error("staged update not installed, keeping the running version:", e instanceof Error ? e.message : e);
    await rm(marker, { force: true }); // a failed stage is not retried on every start
  }
}

async function main(): Promise<void> {
  const here = dirname(fileURLToPath(import.meta.url));
  const dataDir = resolve(env("RTWEB_DATA_DIR") ?? "data");
  await mkdir(join(dataDir, "blobs"), { recursive: true, mode: 0o700 });
  await installStaged(here, dataDir);

  const sealKey = (await secret("RTWEB_SEAL_KEY")) ?? (await persisted(join(dataDir, "seal.key"), () => randomBytes(32).toString("base64"))).value;
  let setupToken = await secret("RTWEB_SETUP_TOKEN");
  if (!setupToken) {
    const p = await persisted(join(dataDir, "setup.token"), () => randomBytes(24).toString("base64url"));
    setupToken = p.value;
    if (p.created) console.log(`first-run setup token (also in ${join(dataDir, "setup.token")}): ${setupToken}`);
  }
  const fixed: Record<string, string> = { RTWEB_SEAL_KEY: sealKey, RTWEB_SETUP_TOKEN: setupToken };
  const config = loadConfig((n) => fixed[n] ?? env(n));

  const runtimeUrl = env("RTWEB_RUNTIME_URL");
  const runtimeToken = await secret("RTWEB_RUNTIME_TOKEN");
  if (!!runtimeUrl !== !!runtimeToken) throw new Error("RTWEB_RUNTIME_URL and RTWEB_RUNTIME_TOKEN[_FILE] go together");

  const storage = sqliteStorage(join(dataDir, "console.db"));
  const deps: Deps = {
    storage,
    version: env("RTWEB_VERSION") ?? "dev",
    now: () => Date.now(),
    config,
    hasher: argon2Hasher,
    spa: {
      assets: await diskAssets(resolve(env("RTWEB_WEB_DIST") ?? join(here, "../../../web/dist"))),
      blobs: diskBlobs(join(dataDir, "blobs")),
      assetToken: () => env("RTWEB_ASSET_TOKEN"),
    },
  };
  let fromEnv = null;
  if (runtimeUrl && runtimeToken) {
    fromEnv = { url: await normalizeRuntimeUrl(runtimeUrl), token: runtimeToken.replace(/^Bearer\s+/i, "") };
  }
  const connector = standaloneConnector({ deps, fromEnv });
  deps.runtimeConnector = connector;
  deps.rtctl = httpRtCtl(() => connector.endpoint());
  await connector.endpoint(); // load the stored connection so origin() is known to the egress allowlist
  deps.fetch = guardedFetch({ allowedOrigins: () => [connector.origin(), config.gitTestOrigin].filter((o): o is string => !!o) });
  setGitTestOrigin(config.gitTestOrigin ?? null);
  deps.apps = appLookup(deps);
  // RTWEB_WASM_BUILDER_URL/_TOKEN: the builder image (builder/Dockerfile), for every language; without it only JS builds, in this process.
  const builderUrl = env("RTWEB_WASM_BUILDER_URL");
  const builderToken = env("RTWEB_WASM_BUILDER_TOKEN");
  if (builderUrl && builderToken) {
    deps.wasmBuild = remoteWasmBuild(builderUrl, builderToken);
    deps.wasmLanguages = WASM_LANGUAGES;
  } else deps.wasmBuild = localWasmBuild;
  const app = createApp(deps);
  const bootstrapFile = env("RTWEB_BOOTSTRAP_FILE");
  if (bootstrapFile) {
    await applyBootstrap(deps, bootstrapFile, {
      read: (p) => readFile(p, "utf8"),
      remove: (p) => rm(p, { force: true }),
      writeSecret: async (c) => {
        const f = join(dataDir, "bootstrap-credentials");
        await writeFile(f, c, { mode: 0o600 });
        return f;
      },
      log: (m) => console.log(m),
    });
  }
  const proxies = trustedProxies(env("RTWEB_TRUSTED_PROXIES"));
  const pending = new Set<Promise<unknown>>();

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      // Set only by the runtime in embedded mode; a caller must never choose them here.
      if (k === "x-rt-client-ip" || k === "x-rt-base-path" || k.startsWith(":")) continue;
      if (Array.isArray(v)) for (const x of v) headers.append(k, x);
      else if (v !== undefined) headers.set(k, v);
    }
    let body: Uint8Array<ArrayBuffer> | undefined;
    if (req.method !== "GET" && req.method !== "HEAD") {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req as AsyncIterable<Buffer>) {
        size += c.length;
        if (size > MAX_BODY) {
          res.writeHead(413, { "content-type": "application/json" }).end('{"error":{"code":"too_large","message":"body too large"}}');
          req.destroy();
          return;
        }
        chunks.push(c);
      }
      body = new Uint8Array(Buffer.concat(chunks));
    }
    const url = new URL(req.url ?? "/", config.origin);
    const ip = clientIp(req, proxies);
    const request = new Request(url, { method: req.method ?? "GET", headers, signal: abort.signal, ...(body ? { body } : {}) });
    const out = await app.fetch(request, {
      ...(ip ? { clientIp: ip } : {}),
      waitUntil: (p) => {
        const t = p.catch((e: unknown) => console.error("background task failed:", e)).finally(() => pending.delete(t));
        pending.add(t);
      },
    });
    const h: Record<string, string | string[]> = {};
    out.headers.forEach((v, k) => {
      if (k !== "set-cookie") h[k] = v;
    });
    const cookies = out.headers.getSetCookie();
    if (cookies.length) h["set-cookie"] = cookies;
    res.writeHead(out.status, out.statusText, h);
    if (!out.body || req.method === "HEAD") return void res.end();
    await pipeline(Readable.fromWeb(out.body as NodeReadableStream), res);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (abortedByClient(e)) return;
      console.error("request failed:", e);
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" }).end('{"error":{"code":"internal","message":"internal error"}}');
      else res.destroy();
    });
  });
  server.requestTimeout = 0; // SSE log streams stay open; the router bounds its own work
  server.headersTimeout = 30_000;

  // The one-minute job tick. The lease keeps two replicas sharing a data dir from running jobs at once.
  const holder = randomUUID();
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      if (!(await storage.lease("scheduler", holder, TICK_MS - 5_000))) return;
      await scheduled(deps);
      await storage.purgeKv();
    } catch (e) {
      console.error("scheduled jobs failed:", e);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), TICK_MS);
  setTimeout(() => void tick(), 5_000).unref();

  const port = Number(env("RTWEB_PORT") ?? 8080);
  const host = env("RTWEB_HOST") ?? "0.0.0.0";
  server.listen(port, host, () => console.log(`runtime-web console (standalone) on http://${host}:${port}, origin ${config.origin}`));

  const stop = (sig: string) => {
    console.log(`${sig}: shutting down`);
    clearInterval(timer);
    server.close();
    server.closeIdleConnections();
    const done = Promise.allSettled([...pending]).finally(() => {
      storage.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 10_000).unref();
    void done;
  };
  process.once("SIGTERM", () => stop("SIGTERM"));
  process.once("SIGINT", () => stop("SIGINT"));
}

const abortedByClient = (e: unknown) => e instanceof Error && (e.name === "AbortError" || (e as NodeJS.ErrnoException).code === "ERR_STREAM_PREMATURE_CLOSE");

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
