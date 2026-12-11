// Disk-backed pieces of the standalone console: the blob store (std:blob on rt) and the console assets,
// read from web/dist instead of the generated src/gen/assets.ts bundle.

import { createReadStream } from "node:fs";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join, relative, sep } from "node:path";
import { Readable } from "node:stream";
import type { AssetManifest, BlobStore } from "../spa.ts";

const KEY_RE = /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/;

/** BlobStore under `root`; keys are relative paths without dot segments. Writes are atomic (temp + rename). */
export function diskBlobs(root: string): BlobStore {
  const pathOf = (key: string) => {
    if (!KEY_RE.test(key) || key.split("/").some((s) => s === "." || s === "..")) throw new Error(`blob: bad key ${key}`);
    return join(root, ...key.split("/"));
  };
  const head = async (key: string) => {
    const s = await stat(pathOf(key)).catch(() => null);
    return s?.isFile() ? { size: s.size } : null;
  };
  return {
    head,
    get: async (key) => {
      const h = await head(key);
      if (!h) return null;
      return { body: Readable.toWeb(createReadStream(pathOf(key))) as ReadableStream<Uint8Array>, size: h.size };
    },
    put: async (key, body) => {
      const p = pathOf(key);
      await mkdir(dirname(p), { recursive: true });
      const bytes = typeof body === "string" ? body : body instanceof Uint8Array ? body : new Uint8Array(await new Response(body).arrayBuffer());
      const tmp = `${p}.${randomBytes(6).toString("hex")}.tmp`;
      await writeFile(tmp, bytes);
      await rename(tmp, p);
    },
  };
}

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8", json: "application/json", webmanifest: "application/manifest+json", map: "application/json",
  svg: "image/svg+xml", txt: "text/plain; charset=utf-8", xml: "application/xml", png: "image/png", jpg: "image/jpeg",
  jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon", woff: "font/woff",
  woff2: "font/woff2", ttf: "font/ttf", wasm: "application/wasm",
};
const TEXT_RE = /(?:^text\/)|json|svg|xml|javascript/;

/** Asset manifest of a built console (web/dist), served by src/spa.ts. Files are read once, on first use. */
export async function diskAssets(dist: string): Promise<AssetManifest> {
  const out: AssetManifest = {};
  const walk = async (dir: string): Promise<void> => {
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) {
        const bytes = await readFile(p);
        const type = TYPES[e.name.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
        const text = TEXT_RE.test(type);
        let cached: Promise<{ default: string }> | undefined;
        out[`/${relative(dist, p).split(sep).join("/")}`] = {
          type,
          etag: `"${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}"`,
          size: bytes.length,
          enc: text ? "text" : "b64",
          load: () => (cached ??= readFile(p).then((b) => ({ default: text ? b.toString("utf8") : b.toString("base64") }))),
        };
      }
    }
  };
  await walk(dist);
  if (!out["/index.html"]) throw new Error(`${dist}/index.html missing: build the console first (npm --prefix web run build)`);
  return out;
}
