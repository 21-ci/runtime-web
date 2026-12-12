import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

export async function collectRuntimeFiles(root) {
  const files = {};
  async function collect(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      // Standalone adapters depend on Node APIs forbidden in runtime-hosted uploads.
      if (path === join(root, "src", "standalone")) continue;
      if (entry.isDirectory()) await collect(path);
      else if (/\.(ts|js|json)$/.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        files[relative(root, path)] = await readFile(path, "utf8");
      }
    }
  }
  await collect(join(root, "src"));
  return files;
}
