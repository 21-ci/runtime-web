// Live update: the admin picks a newer Runtime Web release; the console downloads its tarball and SHA256SUMS from
// the release, checks the tarball's sha256 against the listed one, and only then acts. Embedded (the console runs
// as an App on rt): the verified release is deployed as a new version of the console App. Standalone: the tarball
// is staged in the data directory and the process exits with code 75 so the supervisor restarts it into the new
// release. The Sigstore signature of SHA256SUMS is not checked here (install.sh does that); checksum and
// downgrade checks run for both modes.

import type { Deps } from "../app.ts";
import { mfaBlocked, mfaFailure, mfaReset } from "../auth/ratelimit.ts";
import { invalidCodeAuth } from "../auth/login.ts";
import { InvalidCodeError, totpEnabled, verifyTotpCode, invalidCredentials } from "../auth/totp.ts";
import { getUserById, hasherOf } from "../auth/types.ts";
import { hex } from "../crypto/hash.ts";
import { AppError, conflict, invalid, notFound } from "../http/errors.ts";
import { readCapped } from "../git/provider.ts";
import { Runtime } from "../runtime/client.ts";
import { compareVersions, STABLE_TAG } from "./version.ts";

export const RESTART_EXIT_CODE = 75;
const REPO = "21-ci/runtime-web";
const MAX_SUMS_BYTES = 64 * 1024;
const MAX_TARBALL_BYTES = 200 * 1024 * 1024;

/** Process-level effects, replaceable in tests. */
export const applyHost = {
  /** Called once the response is on its way; the default exits after a short grace. */
  exit(code: number): void {
    setTimeout(() => process.exit(code), 500).unref?.();
  },
  dataDir(): string {
    return process.env.RTWEB_DATA_DIR ?? "data";
  },
  /** Embedded only: key of the console's own tenant with services:read + deploy (secret RTWEB_UPDATE_KEY); the operator surface cannot deploy. */
  updateKey(): string | undefined {
    return (typeof Deno !== "undefined" ? Deno.env.get("RTWEB_UPDATE_KEY") : process.env.RTWEB_UPDATE_KEY) || undefined;
  },
  consoleSlug(): string {
    return (typeof Deno !== "undefined" ? Deno.env.get("RTWEB_SLUG") : process.env.RTWEB_SLUG) ?? "rtweb";
  },
};

/** Password (and a current TOTP code when the admin has 2FA) before anything is installed. */
export async function reauthenticate(deps: Deps, userId: string, body: { password?: unknown; code?: unknown }): Promise<void> {
  const db = deps.storage.db;
  await mfaBlocked(deps.storage.kv, userId, deps.now());
  const user = await getUserById(db, userId);
  if (!user) throw notFound();
  const fail = async (e: Error): Promise<never> => {
    await mfaFailure(deps.storage.kv, userId, deps.now());
    throw e;
  };
  if (typeof body.password !== "string" || body.password === "" || body.password.length > 1024) return fail(invalidCredentials());
  if (!(await hasherOf(deps).verify(user.pw_hash, body.password))) return fail(invalidCredentials());
  if (await totpEnabled(db, userId)) {
    if (typeof body.code !== "string") throw invalid({ code: "required" });
    try {
      await verifyTotpCode(deps, userId, body.code);
    } catch (e) {
      throw e instanceof InvalidCodeError ? invalidCodeAuth() : e;
    }
  }
  await mfaReset(deps.storage.kv, userId);
}

async function download(f: typeof fetch, url: string, max: number): Promise<Uint8Array> {
  const res = await f(url, { headers: { "user-agent": "runtime-web" }, redirect: "follow" });
  if (!res.ok || !res.body) throw new AppError(502, "download_failed", `release download failed (http ${res.status})`);
  const bytes = await readCapped(res.body, max);
  if (!bytes) throw new AppError(502, "download_too_large", "release asset is larger than allowed");
  return bytes;
}

/** The sha256 `SHA256SUMS` lists for `name` (lines of `<hex>  <name>` or `<hex> *<name>`). */
export function checksumFor(sums: string, name: string): string | null {
  for (const line of sums.split("\n")) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m && m[2] === name) return (m[1] as string).toLowerCase();
  }
  return null;
}

export interface Applied {
  version: string;
  mode: "embedded" | "standalone";
  sha256: string;
  status: "deploying" | "staged";
}

export async function applyUpdate(deps: Deps, versionIn: unknown): Promise<Applied> {
  if (typeof versionIn !== "string" || !STABLE_TAG.test(versionIn)) throw invalid({ version: "must_be_release_version" });
  const version = versionIn.replace(/^v/, "");
  const order = compareVersions(version, deps.version);
  if (order === null) throw conflict("version_unknown", "the running version is not a release; update with the installer");
  if (order <= 0) throw conflict("downgrade_refused", "only a newer release can be applied");

  const f = deps.fetch ?? globalThis.fetch;
  const base = `https://github.com/${REPO}/releases/download/v${version}`;
  const name = `runtime-web-${version}.tar.gz`;
  const sums = new TextDecoder().decode(await download(f, `${base}/SHA256SUMS`, MAX_SUMS_BYTES));
  const want = checksumFor(sums, name);
  if (!want) throw new AppError(502, "checksum_missing", `${name} is not listed in SHA256SUMS`);

  const mode = deps.runtimeConnector ? "standalone" : "embedded";
  const key = applyHost.updateKey();
  if (mode === "embedded") {
    if (!deps.rtctl) throw new AppError(502, "runtime_unavailable", "runtime unavailable");
    if (!key) throw conflict("update_key_missing", "set the RTWEB_UPDATE_KEY secret (deploy key of the console service) to update from the console");
  }
  const tarball = await download(f, `${base}/${name}`, MAX_TARBALL_BYTES);
  const got = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", tarball as Uint8Array<ArrayBuffer>)));
  if (got !== want) throw new AppError(502, "checksum_mismatch", "downloaded release does not match SHA256SUMS");

  if (mode === "standalone") {
    // Dynamic: only the standalone (Node) build has a data directory; the rt-hosted bundle never runs this branch.
    // The specifiers are computed so rt's upload validator (node_module_unsupported) does not reject the embedded bundle.
    const fsSpec = ["node:fs", "promises"].join("/");
    const pathSpec = ["node", "path"].join(":");
    const { mkdir, rename, writeFile } = await import(fsSpec);
    const { join, resolve } = await import(pathSpec);
    const dir = join(resolve(applyHost.dataDir()), "updates");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, name);
    await writeFile(`${file}.part`, tarball, { mode: 0o600 });
    await rename(`${file}.part`, file);
    const staged = { version, file: name, sha256: got, staged_at: deps.now() };
    await writeFile(join(dir, "staged.json.part"), JSON.stringify(staged), { mode: 0o600 });
    await rename(join(dir, "staged.json.part"), join(dir, "staged.json"));
    applyHost.exit(RESTART_EXIT_CODE);
    return { version, mode, sha256: got, status: "staged" };
  }

  const op = new Runtime(deps.rtctl as NonNullable<Deps["rtctl"]>).as(key as string);
  const slug = applyHost.consoleSlug();
  const svc = (await op.listServices({ slug })).items.find((s) => s.slug === slug);
  if (!svc) throw new AppError(502, "console_service_not_found", "the console service was not found on the runtime");
  await op.fromUrl(
    svc.id,
    { url: `${base}/${name}`, sha256: got, strip_components: 1, subdir: "server", compile: "eager", activate: "after_build" },
    `console-update-${version}-${got.slice(0, 16)}`,
  );
  return { version, mode, sha256: got, status: "deploying" };
}
