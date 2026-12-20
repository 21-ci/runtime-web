// A build request: validation, and materializing its files (or archive) into a fresh directory.

import { spawn } from "node:child_process";
import { chownSync, mkdirSync, readdirSync, lstatSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { isWasmLanguage, WASM_LANGUAGES, type WasmLanguage } from "../../apps/wasm-build.ts";
import { LIMITS } from "./limits.ts";

export class BadRequest extends Error {}

export interface ParsedRequest {
  language: WasmLanguage;
  entry: string | undefined;
  files: Record<string, string> | undefined;
  archive: Buffer | undefined;
}

/** Validate a project-relative path: no absolute, `..`, backslash, NUL or empty segments. */
export function cleanPath(p: string): string {
  if (!p || p.length > 255 || /[\0\\]/.test(p) || p.startsWith("/")) throw new BadRequest(`bad file path: ${JSON.stringify(p.slice(0, 80))}`);
  const n = posix.normalize(p);
  if (n === "." || n === ".." || n.startsWith("../") || n.endsWith("/") || n !== p) throw new BadRequest(`bad file path: ${JSON.stringify(p.slice(0, 80))}`);
  return n;
}

export function parseRequest(body: unknown): ParsedRequest {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new BadRequest("body must be a JSON object");
  const b = body as Record<string, unknown>;
  if (!isWasmLanguage(b.language)) throw new BadRequest(`language must be one of ${WASM_LANGUAGES.join(", ")}`);
  if ((b.files === undefined) === (b.archive === undefined)) throw new BadRequest("send exactly one of files and archive");
  let entry: string | undefined;
  if (b.entry !== undefined) {
    if (typeof b.entry !== "string") throw new BadRequest("entry must be a string");
    entry = cleanPath(b.entry);
  }
  let files: Record<string, string> | undefined;
  let archive: Buffer | undefined;
  if (b.files !== undefined) {
    if (typeof b.files !== "object" || b.files === null || Array.isArray(b.files)) throw new BadRequest("files must be an object of path → text");
    files = {};
    let total = 0;
    const entries = Object.entries(b.files);
    if (entries.length === 0) throw new BadRequest("files is empty");
    if (entries.length > LIMITS.maxFiles) throw new BadRequest(`more than ${LIMITS.maxFiles} files`);
    for (const [path, content] of entries) {
      if (typeof content !== "string") throw new BadRequest(`${path}: content must be a string`);
      const size = Buffer.byteLength(content);
      if (size > LIMITS.maxFileBytes) throw new BadRequest(`${path}: larger than ${LIMITS.maxFileBytes} bytes`);
      total += size;
      files[cleanPath(path)] = content;
    }
    if (total > LIMITS.maxProjectBytes) throw new BadRequest(`project larger than ${LIMITS.maxProjectBytes} bytes`);
  } else {
    if (typeof b.archive !== "string") throw new BadRequest("archive must be a base64 string");
    archive = Buffer.from(b.archive, "base64");
    if (archive.length === 0) throw new BadRequest("archive is empty");
  }
  return { language: b.language, entry, files, archive };
}

/** Hand a tree to the unprivileged build user (the server runs as root inside the container, with only CAP_CHOWN/SETUID/SETGID). */
export function chownTree(path: string, uid: number, gid: number): void {
  chownSync(path, uid, gid);
  if (lstatSync(path).isDirectory()) for (const name of readdirSync(path)) chownTree(join(path, name), uid, gid);
}

export function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, { mode: 0o644 });
  }
}

function tar(args: string[], input?: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn("tar", args, { stdio: ["pipe", "pipe", "pipe"], env: { PATH: process.env.PATH ?? "", LC_ALL: "C" } });
    let out = "";
    let err = "";
    p.stdout.on("data", (d: Buffer) => { if (out.length < 8 * 1024 * 1024) out += d.toString("latin1"); });
    p.stderr.on("data", (d: Buffer) => { if (err.length < 4096) err += d.toString(); });
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(out) : reject(new BadRequest(`archive is not a valid tar.gz: ${err.trim() || `tar exit ${code}`}`))));
    p.stdin.on("error", () => {});
    p.stdin.end(input);
  });
}

/** Extract a .tar.gz into `dir`: regular files and directories only, relative paths, bounded in count and size. */
export async function extractArchive(dir: string, archive: Buffer): Promise<void> {
  const listing = await tar(["-tvzf", "-"], archive);
  let files = 0;
  let total = 0;
  for (const line of listing.split("\n")) {
    if (!line) continue;
    const m = /^([-dlhcbps])\S{9}\s+\S+\s+(\d+)\s+\S+\s+\S+\s+(.*)$/.exec(line);
    if (!m) throw new BadRequest("archive listing not understood");
    const [, kind, size, name] = m as unknown as [string, string, string, string];
    if (kind !== "-" && kind !== "d") throw new BadRequest(`archive entry ${JSON.stringify(name.slice(0, 80))} is not a regular file or directory`);
    const bare = name.replace(/^\.\//, "").replace(/\/$/, "");
    if (bare !== "" && bare !== ".") cleanPath(bare);
    if (kind === "-") {
      files++;
      total += Number(size);
      if (Number(size) > LIMITS.maxFileBytes) throw new BadRequest(`${bare}: larger than ${LIMITS.maxFileBytes} bytes`);
    }
    if (files > LIMITS.maxFiles) throw new BadRequest(`more than ${LIMITS.maxFiles} files`);
    if (total > LIMITS.maxProjectBytes) throw new BadRequest(`project larger than ${LIMITS.maxProjectBytes} bytes`);
  }
  if (files === 0) throw new BadRequest("archive has no files");
  await tar(["-xzf", "-", "-C", dir, "--no-same-owner", "--no-same-permissions", "--no-overwrite-dir"], archive);
}
