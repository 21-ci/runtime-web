// One build: a fresh directory, an unprivileged uid, a scrubbed environment, a deadline and bounded output.
// The container the builder runs in has no network, a read-only root, and no capability but CAP_CHOWN/SETUID/SETGID;
// a toolchain process runs as BUILD_UID, so it can neither read the builder's own environment (the auth token) nor
// touch another build's directory.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { WasmBuildError } from "../../apps/wasm-build.ts";
import { LIMITS } from "./limits.ts";
import { chownTree } from "./project.ts";

export const BUILD_UID = Number(process.env.RTWEB_BUILDER_UID ?? 20001);
export const WORK_ROOT = process.env.RTWEB_BUILDER_WORK ?? "/tmp";
export const isRoot = (): boolean => process.getuid?.() === 0;

export interface RunOpts {
  cwd?: string;
  env?: Record<string, string>;
}

/** What a recipe sees of its build: the directories, and `run`, which executes a toolchain command and logs it. */
export interface BuildCtx {
  /** The build's private root: src/, out.wasm, tmp/, home/. */
  root: string;
  /** The project, as the user sent it. */
  src: string;
  /** Where the recipe must leave the component. */
  out: string;
  /** Environment common to every process of this build. */
  env: Record<string, string>;
  /** Runs a command; resolves with its stdout, rejects with WasmBuildError (carrying the logs) on a non-zero exit or timeout. */
  run(cmd: string, args: string[], opts?: RunOpts): Promise<string>;
  /** Appends a line to the build log. */
  log(line: string): void;
}

class Log {
  private head = "";
  private tail = "";
  private dropped = 0;
  push(s: string): void {
    const cap = LIMITS.maxLogBytes;
    if (this.head.length < cap / 2) {
      const room = cap / 2 - this.head.length;
      this.head += s.slice(0, room);
      s = s.slice(room);
    }
    if (!s) return;
    this.tail += s;
    if (this.tail.length > cap / 2) {
      this.dropped += this.tail.length - cap / 2;
      this.tail = this.tail.slice(this.tail.length - cap / 2);
    }
  }
  text(): string {
    return this.dropped ? `${this.head}\n… ${this.dropped} bytes of output dropped …\n${this.tail}` : this.head + this.tail;
  }
}

export interface Built {
  component: Uint8Array;
  logs: string;
}

/** The build's base environment: nothing from the builder's own (no token, no proxy), tool locations from the image. */
function baseEnv(root: string): Record<string, string> {
  return {
    PATH: process.env.RTWEB_BUILDER_PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: join(root, "home"),
    TMPDIR: join(root, "tmp"),
    LANG: "C.UTF-8",
    LC_ALL: "C.UTF-8",
    SOURCE_DATE_EPOCH: "0",
  };
}

const WASM_MAGIC = [0x00, 0x61, 0x73, 0x6d];
const COMPONENT_VERSION = [0x0d, 0x00, 0x01, 0x00];

/** Run `recipe` in a new build directory; the directory is gone afterwards, success or not. */
export async function withBuild(
  prepare: (src: string) => Promise<void> | void,
  recipe: (ctx: BuildCtx) => Promise<void>,
): Promise<Built> {
  const started = Date.now();
  const deadline = started + LIMITS.buildSeconds * 1000;
  const root = mkdtempSync(join(WORK_ROOT, "b-"));
  const log = new Log();
  try {
    for (const d of ["src", "tmp", "home"]) mkdirSync(join(root, d));
    const ctx: BuildCtx = {
      root,
      src: join(root, "src"),
      out: join(root, "out.wasm"),
      env: baseEnv(root),
      log: (line) => log.push(`${line}\n`),
      run: (cmd, args, opts = {}) => runProcess(ctx, log, deadline, cmd, args, opts),
    };
    await prepare(ctx.src);
    if (isRoot()) chownTree(root, BUILD_UID, BUILD_UID);
    try {
      await recipe(ctx);
    } catch (e) {
      if (e instanceof WasmBuildError) throw e;
      throw new WasmBuildError(e instanceof Error ? e.message : String(e), log.text());
    }
    let size: number;
    try {
      size = statSync(ctx.out).size;
    } catch {
      throw new WasmBuildError("the build produced no component", log.text());
    }
    if (size > LIMITS.maxComponentBytes) throw new WasmBuildError(`the component is ${size} bytes; the limit is ${LIMITS.maxComponentBytes}`, log.text());
    const bytes = readFileSync(ctx.out);
    if (!WASM_MAGIC.every((b, i) => bytes[i] === b)) throw new WasmBuildError("the build output is not WebAssembly", log.text());
    if (!COMPONENT_VERSION.every((b, i) => bytes[4 + i] === b)) throw new WasmBuildError("the build output is a core module, not a component", log.text());
    return { component: bytes, logs: log.text() };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function runProcess(ctx: BuildCtx, log: Log, deadline: number, cmd: string, args: string[], opts: RunOpts): Promise<string> {
  const left = deadline - Date.now();
  const shown = [cmd.split("/").pop(), ...args].join(" ");
  log.push(`$ ${shown.length > 300 ? `${shown.slice(0, 300)}…` : shown}\n`);
  if (left <= 0) return Promise.reject(new WasmBuildError(`the build timed out after ${LIMITS.buildSeconds}s`, log.text()));
  return new Promise((resolve, reject) => {
    // ulimit -f bounds what one process can write; exec keeps the process group's leader the tool itself.
    const child = spawn("/bin/sh", ["-c", `ulimit -f ${Math.floor(LIMITS.maxWriteBytes / 512)}; exec "$0" "$@"`, cmd, ...args], {
      cwd: opts.cwd ?? ctx.src,
      env: { ...ctx.env, ...opts.env },
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      ...(isRoot() ? { uid: BUILD_UID, gid: BUILD_UID } : {}),
    });
    let out = "";
    child.stdout.on("data", (d: Buffer) => {
      const s = d.toString();
      if (out.length < 1024 * 1024) out += s;
      log.push(s);
    });
    child.stderr.on("data", (d: Buffer) => log.push(d.toString()));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
    }, left);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new WasmBuildError(`${cmd}: ${e.message}`, log.text()));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      killGroup(child.pid); // stragglers the tool left behind
      if (timedOut) return reject(new WasmBuildError(`the build timed out after ${LIMITS.buildSeconds}s`, log.text()));
      if (code === 0) return resolve(out);
      const why = signal ? `was killed by ${signal}` : `exited with ${code}`;
      reject(new WasmBuildError(`${cmd.split("/").pop()} ${why}`, log.text()));
    });
  });
}

function killGroup(pid: number | undefined): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    /* already gone */
  }
}
