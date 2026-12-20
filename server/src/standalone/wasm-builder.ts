// The component builder as a service: the console cannot compile Python, Rust, C/C++ or Go itself, and an embedded
// console cannot compile anything. Run by builder/Dockerfile (no network, read-only root); see builder/README in the
// Dockerfile header for the toolchains.
//
//   GET  /healthz            200 {ok:true}                      (no auth)
//   GET  /v1/capabilities    200 {languages:{<lang>:{toolchain}}}
//   POST /v1/build           {language, files:{path:text}} | {language, archive:<base64 tar.gz>}, optional entry
//                            200 {component:<base64>, logs}  ·  422 {message, logs}  ·  400/401/413/503 {message}
// Auth: `Authorization: Bearer $RTWEB_BUILDER_TOKEN` (≥16 chars). Listens on $RTWEB_BUILDER_SOCKET if set, else
// $RTWEB_BUILDER_HOST:$RTWEB_BUILDER_PORT (127.0.0.1:8788).

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { chmodSync, rmSync } from "node:fs";
import { WasmBuildError } from "../apps/wasm-build.ts";
import { LIMITS } from "./builder/limits.ts";
import { BadRequest, extractArchive, parseRequest, writeFiles } from "./builder/project.ts";
import { RECIPES, validate } from "./builder/recipes.ts";
import { withBuild } from "./builder/sandbox.ts";

const token = process.env.RTWEB_BUILDER_TOKEN ?? "";
if (token.length < 16) throw new Error("RTWEB_BUILDER_TOKEN: at least 16 characters");
const socket = process.env.RTWEB_BUILDER_SOCKET;
const port = Number(process.env.RTWEB_BUILDER_PORT ?? 8788);
const host = process.env.RTWEB_BUILDER_HOST ?? "127.0.0.1";

const authorized = (h: string | undefined): boolean => {
  const a = Buffer.from(h ?? "");
  const b = Buffer.from(`Bearer ${token}`);
  return a.length === b.length && timingSafeEqual(a, b);
};

function send(res: ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(JSON.stringify(body));
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > LIMITS.maxRequestBytes) {
        reject(new TooLarge());
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
class TooLarge extends Error {}

// One build at a time (a toolchain is heavy); a few wait, the rest are refused so a caller can back off.
let tail: Promise<unknown> = Promise.resolve();
let waiting = 0;

async function build(body: unknown): Promise<{ component: string; logs: string }> {
  const r = parseRequest(body);
  const recipe = RECIPES[r.language];
  const built = await withBuild(
    async (src) => {
      if (r.files) writeFiles(src, r.files);
      else if (r.archive) await extractArchive(src, r.archive);
    },
    async (ctx) => {
      await recipe.build(ctx, r.entry);
      await validate(ctx);
    },
  );
  return { component: Buffer.from(built.component).toString("base64"), logs: built.logs };
}

const server = createServer(async (req, res) => {
  try {
    const path = (req.url ?? "").split("?")[0];
    if (path === "/healthz") return send(res, 200, { ok: true });
    if (!authorized(req.headers.authorization)) return send(res, 401, { message: "unauthorized" });
    if (path === "/v1/capabilities" && req.method === "GET") {
      return send(res, 200, { languages: Object.fromEntries(Object.entries(RECIPES).map(([k, v]) => [k, { toolchain: v.toolchain }])) });
    }
    if (path !== "/v1/build") return send(res, 404, { message: "not found" });
    if (req.method !== "POST") return send(res, 405, { message: "POST only" });
    let json: unknown;
    try {
      json = JSON.parse((await readBody(req)).toString("utf8"));
    } catch (e) {
      if (e instanceof TooLarge) return send(res, 413, { message: `request larger than ${LIMITS.maxRequestBytes} bytes` });
      return send(res, 400, { message: "body is not JSON" });
    }
    if (waiting >= LIMITS.maxQueue) return send(res, 503, { message: "the builder is busy, retry shortly" });
    waiting++;
    const run = tail.then(() => build(json));
    tail = run.catch(() => undefined);
    try {
      send(res, 200, await run);
    } finally {
      waiting--;
    }
  } catch (e) {
    if (e instanceof BadRequest) return send(res, 400, { message: e.message });
    if (e instanceof WasmBuildError) return send(res, 422, { message: e.message, logs: e.logs });
    console.error(e);
    if (!res.headersSent) send(res, 500, { message: "build failed" });
  }
});
server.requestTimeout = (LIMITS.buildSeconds + 30) * 1000;
server.headersTimeout = 15_000;

if (socket) {
  rmSync(socket, { force: true });
  server.listen(socket, () => {
    chmodSync(socket, 0o660);
    console.log(`component builder on ${socket}`);
  });
} else server.listen(port, host, () => console.log(`component builder on ${host}:${port}`));
