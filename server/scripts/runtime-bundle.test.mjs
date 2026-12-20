import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { collectRuntimeFiles } from "./runtime-bundle.mjs";

test("runtime upload excludes standalone sources but retains runtime modules and assets", async () => {
  const root = await mkdtemp(join(tmpdir(), "rtweb-bundle-"));
  try {
    await mkdir(join(root, "src", "standalone", "nested"), { recursive: true });
    await mkdir(join(root, "src", "gen"));
    const sources = {
      "src/main.ts": 'import "./app.ts";',
      "src/app.ts": "export const app = {};",
      "src/gen/assets.json": '{"assets":[]}',
      "src/gen/assets.js": "export const assets = {};",
      "src/standalone/main.ts": 'import "node:http";',
      "src/standalone/nested/db.ts": 'import "node:sqlite";',
      "src/types.d.ts": "declare const runtime: unknown;",
    };
    for (const [path, source] of Object.entries(sources)) await writeFile(join(root, path), source);
    assert.deepEqual(await collectRuntimeFiles(root), {
      "src/main.ts": sources["src/main.ts"],
      "src/app.ts": sources["src/app.ts"],
      "src/gen/assets.json": sources["src/gen/assets.json"],
      "src/gen/assets.js": sources["src/gen/assets.js"],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
