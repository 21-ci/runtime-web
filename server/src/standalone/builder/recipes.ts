// One recipe per language: the toolchain commands that turn a project directory into ctx.out. Every tool, crate and
// module a recipe uses is baked into the image (builder/Dockerfile); there is no network at build time.

import { copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { WasmBuildError, type WasmLanguage } from "../../apps/wasm-build.ts";
import type { BuildCtx } from "./sandbox.ts";

const ROOT = process.env.RTWEB_BUILDER_ROOT ?? "/opt/rtweb";
const WIT_HTTP = join(ROOT, "wit-http");
const WASM_TOOLS = "/opt/wasm-tools/wasm-tools";
const RUST = "/opt/rustup/toolchains/1.100.1-x86_64-unknown-linux-gnu";
const SYSTEM_PATH = "/usr/local/bin:/usr/bin:/bin";

export interface Recipe {
  /** Shown by /v1/capabilities. */
  toolchain: string;
  /** Entry candidates, first present wins; the request's `entry` overrides. */
  entries: string[];
  build(ctx: BuildCtx, entry: string | undefined): Promise<void>;
}

/** Every file under `dir`, as paths relative to it. */
function listFiles(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const d of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const p = rel ? `${rel}/${d.name}` : d.name;
    if (d.isDirectory()) out.push(...listFiles(dir, p));
    else if (d.isFile()) out.push(p);
  }
  return out;
}

function pickEntry(ctx: BuildCtx, recipe: Recipe, entry: string | undefined): string {
  const e = entry ?? recipe.entries.find((c) => existsSync(join(ctx.src, c)));
  if (e === undefined) throw new WasmBuildError(`no entry file: add ${recipe.entries.join(" or ")}`);
  if (!existsSync(join(ctx.src, e))) throw new WasmBuildError(`${e} is missing`);
  return e;
}

const js: Recipe = {
  toolchain: "componentize-js 0.23.0 (StarlingMonkey)",
  entries: ["app.js", "app.ts", "src/app.js", "src/app.ts", "index.js", "index.ts"],
  async build(ctx, entry) {
    const file = pickEntry(ctx, js, entry);
    await ctx.run(process.execPath, [
      "--experimental-transform-types",
      "--disable-warning=ExperimentalWarning",
      join(ROOT, "src/standalone/builder/build-js.ts"),
      join(ctx.src, file),
      ctx.out,
    ]);
  },
};

const python: Recipe = {
  toolchain: "componentize-py 0.26.0",
  entries: ["app.py"],
  async build(ctx, entry) {
    const file = pickEntry(ctx, python, entry);
    if (!/^[A-Za-z_][A-Za-z0-9_]*\.py$/.test(file)) throw new WasmBuildError(`${file}: the entry must be a top-level module such as app.py`);
    const mod = file.slice(0, -3);
    if (mod === "wit_world" || mod === "componentize_py_types") throw new WasmBuildError(`${file}: that module name is reserved`);
    await ctx.run("/opt/py/bin/componentize-py", ["-d", WIT_HTTP, "-w", "handler", "componentize", "-p", ctx.src, mod, "-o", ctx.out], {
      env: { PATH: SYSTEM_PATH },
    });
  },
};

const rust: Recipe = {
  toolchain: "rustc 1.100.1, wasm32-wasip2, wasip2 2.0",
  entries: ["Cargo.toml"],
  async build(ctx) {
    if (!existsSync(join(ctx.src, "Cargo.toml"))) throw new WasmBuildError("Cargo.toml is missing");
    const target = join(ctx.root, "target");
    await ctx.run(
      join(RUST, "bin/cargo"),
      [
        "build", "--release", "--target", "wasm32-wasip2", "--offline",
        "--config", 'source.crates-io.replace-with="vendored"',
        "--config", 'source.vendored.directory="/opt/crates"',
      ],
      { env: { PATH: `${join(RUST, "bin")}:${SYSTEM_PATH}`, CARGO_HOME: join(ctx.root, "home/.cargo"), CARGO_TARGET_DIR: target, CARGO_TERM_COLOR: "never" } },
    );
    const dir = join(target, "wasm32-wasip2/release");
    const wasm = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".wasm")) : [];
    if (wasm.length !== 1) {
      throw new WasmBuildError(wasm.length ? `the crate built several .wasm files (${wasm.join(", ")})` : 'no .wasm was built: set crate-type = ["cdylib"] in [lib]');
    }
    copyFileSync(join(dir, wasm[0]!), ctx.out);
  },
};

const c: Recipe = {
  toolchain: "wasi-sdk 35 (clang, wasm32-wasip2), wit-bindgen 0.64.1",
  entries: ["app.c", "app.cc", "app.cpp", "main.c", "main.cpp"],
  async build(ctx, entry) {
    pickEntry(ctx, c, entry);
    const gen = join(ctx.root, "gen");
    const obj = join(ctx.root, "obj");
    const sdk = "/opt/wasi-sdk/bin";
    const env = { PATH: `${sdk}:${SYSTEM_PATH}` };
    await ctx.run("/opt/wit-bindgen/wit-bindgen", ["c", WIT_HTTP, "--world", "handler", "--out-dir", gen], { env });
    const srcs = listFiles(ctx.src).filter((f) => /\.(c|cc|cpp|cxx)$/.test(f));
    const cxx = srcs.some((f) => !f.endsWith(".c"));
    const objs: string[] = [];
    const compile = async (src: string, abs: string, i: number): Promise<void> => {
      const o = join(obj, `${i}.o`);
      objs.push(o);
      const clang = src.endsWith(".c") ? "wasm32-wasip2-clang" : "wasm32-wasip2-clang++";
      await ctx.run(join(sdk, clang), ["-O2", "-c", "-I", gen, "-I", ctx.src, "-o", o, abs], { env });
    };
    await ctx.run("/bin/mkdir", ["-p", obj]);
    let i = 0;
    for (const s of srcs) await compile(s, join(ctx.src, s), i++);
    await compile("handler.c", join(gen, "handler.c"), i++);
    await ctx.run(join(sdk, cxx ? "wasm32-wasip2-clang++" : "wasm32-wasip2-clang"), ["-mexec-model=reactor", "-o", ctx.out, ...objs, join(gen, "handler_component_type.o")], { env });
  },
};

const go: Recipe = {
  toolchain: "TinyGo 0.45.0 (wasip2), Go 1.27.5, wasi-http-go",
  entries: ["main.go"],
  async build(ctx, entry) {
    pickEntry(ctx, go, entry);
    if (!existsSync(join(ctx.src, "go.mod"))) {
      // The module the image's module cache was filled for; an app that only imports wasi-http-go needs nothing else.
      writeFileSync(join(ctx.src, "go.mod"), readFileSync("/opt/go.mod", "utf8").replace(/^module .*$/m, "module app"));
      copyFileSync("/opt/go.sum", join(ctx.src, "go.sum"));
    }
    const env = {
      PATH: `/opt/tinygo/bin:/opt/go/bin:/opt/wasm-tools:${SYSTEM_PATH}`,
      GOROOT: "/opt/go",
      GOMODCACHE: "/opt/gomod",
      GOCACHE: join(ctx.root, "cache/go"),
      XDG_CACHE_HOME: join(ctx.root, "cache"),
      GOFLAGS: "-mod=mod",
      GOPROXY: "off",
      GOSUMDB: "off",
      GOTOOLCHAIN: "local",
      GOTELEMETRY: "off",
      CGO_ENABLED: "0",
    };
    const dir = (await ctx.run("/opt/go/bin/go", ["list", "-m", "-f", "{{.Dir}}", "github.com/ydnar/wasi-http-go"], { env })).trim();
    await ctx.run("/opt/tinygo/bin/tinygo", ["build", "-target=wasip2", "-o", ctx.out, "--wit-package", join(dir, "wit"), "--wit-world", "proxy", "."], { env });
  },
};

/** C++ shares C's toolchain: the compiler is picked per source file. */
const cpp: Recipe = { ...c, entries: ["app.cpp", "app.cc", "main.cpp", "app.c", "main.c"], build: (ctx, entry) => c.build(ctx, entry) };

export const RECIPES: Record<WasmLanguage, Recipe> = { js, python, rust, c, cpp, go };

/** After a recipe: the component must pass wasm-tools' validator. */
export async function validate(ctx: BuildCtx): Promise<void> {
  await ctx.run(WASM_TOOLS, ["validate", ctx.out], { env: { PATH: SYSTEM_PATH } });
}
