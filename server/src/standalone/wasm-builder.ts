// The JS → component build as a service, for a console that runs inside the runtime and cannot build itself.
// Run: RTWEB_WASM_BUILDER_TOKEN=… [RTWEB_WASM_BUILDER_PORT=8788] node --experimental-strip-types src/standalone/wasm-builder.ts
// POST / with the JS source as the body and `Authorization: Bearer <token>`: 200 application/wasm, or 422 {message}.

import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { WasmBuildError } from "../apps/wasm-build.ts";
import { buildJsComponent } from "./wasm-build.ts";

const MAX_SOURCE = 512 * 1024;
const token = process.env.RTWEB_WASM_BUILDER_TOKEN ?? "";
if (token.length < 16) throw new Error("RTWEB_WASM_BUILDER_TOKEN: at least 16 characters");
const port = Number(process.env.RTWEB_WASM_BUILDER_PORT ?? 8788);
const host = process.env.RTWEB_WASM_BUILDER_HOST ?? "127.0.0.1";

const authorized = (h: string | undefined): boolean => {
  const a = Buffer.from(h ?? "");
  const b = Buffer.from(`Bearer ${token}`);
  return a.length === b.length && timingSafeEqual(a, b);
};

// One build at a time: each holds a JS engine in memory.
let tail: Promise<unknown> = Promise.resolve();

createServer((req, res) => {
  const fail = (code: number, message: string) => {
    res.writeHead(code, { "Content-Type": "application/json" }).end(JSON.stringify({ message }));
  };
  if (req.method !== "POST") return fail(405, "POST only");
  if (!authorized(req.headers.authorization)) return fail(401, "unauthorized");
  const chunks: Buffer[] = [];
  let size = 0;
  req.on("data", (c: Buffer) => {
    size += c.length;
    if (size > MAX_SOURCE) {
      fail(413, "source too large");
      req.destroy();
    } else chunks.push(c);
  });
  req.on("end", () => {
    if (size > MAX_SOURCE) return;
    const source = Buffer.concat(chunks).toString("utf8");
    const run = tail.then(() => buildJsComponent(source));
    tail = run.catch(() => undefined);
    run.then(
      (bytes) => res.writeHead(200, { "Content-Type": "application/wasm" }).end(bytes),
      (e: unknown) => (e instanceof WasmBuildError ? fail(422, e.message) : (console.error(e), fail(500, "build failed"))),
    );
  });
}).listen(port, host, () => console.log(`wasm builder on ${host}:${port}`));
