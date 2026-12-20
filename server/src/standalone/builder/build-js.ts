// Child process of a JS build: node build-js.ts <entry file> <out.wasm>. A .ts entry has its types stripped first.
import { readFileSync, writeFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { buildJsComponent } from "../wasm-build.ts";

const [entry, out] = process.argv.slice(2) as [string, string];
let source = readFileSync(entry, "utf8");
if (/\.m?ts$/.test(entry)) source = stripTypeScriptTypes(source);
try {
  writeFileSync(out, await buildJsComponent(source));
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
process.exit(0);
