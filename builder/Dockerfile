# syntax=docker/dockerfile:1.7
#
# Runtime Web component builder: turns source in JS, TypeScript, Python, Rust, C/C++ or Go into a WASI 0.2
# `wasi:http/incoming-handler` component. It runs with no network: every dependency a build may use (crates, Go
# modules, the Python and JS toolchains) is baked in here, at pinned versions.
#
#   docker build -f builder/Dockerfile -t rtweb-builder:dev .     (context: the repository root)
#
# Toolchains (latest stable on 2026-12-13):
#   componentize-js 0.23.0 (StarlingMonkey; the version server/wit targets)    componentize-py 0.26.0
#   Rust 1.100.1 + wasm32-wasip2 (wasip2 crate)                                wasi-sdk 35 (clang wasm32-wasip2)
#   TinyGo 0.45.0 + Go 1.27.5 (wasi-http-go)                                   wasm-tools 1.264.0, wit-bindgen 0.64.1
ARG NODE_IMAGE=node:24.19.0-bookworm-slim

# ---- download and verify the prebuilt toolchains ------------------------------------------------------------------
FROM ${NODE_IMAGE} AS dl
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl && rm -rf /var/lib/apt/lists/*
WORKDIR /dl
RUN set -eu; \
  get() { curl -fsSL --retry 3 -o "$1" "$2"; echo "$3  $1" | sha256sum -c -; mkdir -p "/out/$4"; tar -xzf "$1" -C "/out/$4" --strip-components=1; rm "$1"; }; \
  get wasi-sdk.tgz   https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-35/wasi-sdk-35.0-x86_64-linux.tar.gz 92848e3c1e3ba924d88489232ab916af7e7ff143ae9dd5f0e437ee0ba4e88d72 wasi-sdk; \
  get wasm-tools.tgz https://github.com/bytecodealliance/wasm-tools/releases/download/v1.264.0/wasm-tools-1.264.0-x86_64-linux.tar.gz cd8f0476b2cf39b5ea938b1617cfd26b288323049ba623db111b49da718fd4a1 wasm-tools; \
  get wit-bindgen.tgz https://github.com/bytecodealliance/wit-bindgen/releases/download/v0.64.1/wit-bindgen-0.64.1-x86_64-linux.tar.gz 89a947e25c2d5916e58c5d26a9e5c1e075844c5002644b1c37cf81be62a2558f wit-bindgen; \
  get tinygo.tgz     https://github.com/tinygo-org/tinygo/releases/download/v0.45.0/tinygo0.45.0.linux-amd64.tar.gz a8557e525b8b125b02ca52b6ece5ec3bd9bda8e6d9a04321a3b3a9c5c82bc8a8 tinygo; \
  get go.tgz         https://go.dev/dl/go1.27.5.linux-amd64.tar.gz 174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91 go
# ---- Rust toolchain and the offline crate source ------------------------------------------------------------------
FROM ${NODE_IMAGE} AS rust
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl gcc libc6-dev && rm -rf /var/lib/apt/lists/*
ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo
RUN set -eu; \
  base=https://static.rust-lang.org/rustup/archive/1.29.3/x86_64-unknown-linux-gnu; \
  curl -fsSL -o /tmp/rustup-init $base/rustup-init; curl -fsSL -o /tmp/rustup-init.sha256 $base/rustup-init.sha256; \
  (cd /tmp && echo "$(cut -d' ' -f1 rustup-init.sha256)  rustup-init" | sha256sum -c -); chmod +x /tmp/rustup-init; \
  /tmp/rustup-init -y --profile minimal --default-toolchain 1.100.1 --target wasm32-wasip2 --no-modify-path; \
  rm -rf /opt/rustup/downloads /opt/rustup/tmp /tmp/rustup-init*
COPY builder/seed/rust /seed
RUN set -eu; mkdir /seed/src; mv /seed/lib.rs /seed/src/lib.rs; cd /seed; \
  PATH=/opt/cargo/bin:$PATH cargo vendor /opt/crates > /dev/null; du -sh /opt/crates

# ---- Go module cache for wasi-http-go -----------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS gomod
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git && rm -rf /var/lib/apt/lists/*
COPY --from=dl /out/go /opt/go
COPY builder/seed/go /seed
ENV GOMODCACHE=/opt/gomod GOCACHE=/tmp/gocache GOFLAGS=-modcacherw PATH=/opt/go/bin:$PATH
RUN set -eu; cd /seed; go get github.com/ydnar/wasi-http-go@latest && go mod download all && go mod tidy && cp go.mod go.sum /opt/; ls /opt/gomod/github.com/ydnar; cat /opt/go.mod

# ---- the image ----------------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE}
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev python3 python3-venv tar gzip \
  && rm -rf /var/lib/apt/lists/*
COPY --from=dl /out/wasi-sdk /opt/wasi-sdk
COPY --from=dl /out/wasm-tools /opt/wasm-tools
COPY --from=dl /out/wit-bindgen /opt/wit-bindgen
COPY --from=dl /out/tinygo /opt/tinygo
COPY --from=dl /out/go /opt/go
COPY --from=rust /opt/rustup /opt/rustup
COPY --from=rust /opt/crates /opt/crates
COPY --from=gomod /opt/gomod /opt/gomod
RUN python3 -m venv /opt/py && /opt/py/bin/pip install --no-cache-dir componentize-py==0.26.0 && /opt/py/bin/pip uninstall -y pip >/dev/null; \
  chmod -R a+rX /opt/gomod

WORKDIR /opt/rtweb
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY server/wit ./wit
COPY builder/wit-http ./wit-http
COPY server/src/apps/wasm-build.ts ./src/apps/
COPY server/src/standalone/wasm-build.ts server/src/standalone/wasm-builder.ts ./src/standalone/
COPY server/src/standalone/builder ./src/standalone/builder
RUN cp -r wit/deps wit-http/deps

ENV NODE_ENV=production \
  RTWEB_BUILDER_ROOT=/opt/rtweb \
  RTWEB_BUILDER_WORK=/work \
  RTWEB_BUILDER_HOST=0.0.0.0
VOLUME ["/work"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["node", "--experimental-transform-types", "--disable-warning=ExperimentalWarning", "src/standalone/builder/healthcheck.ts"]
CMD ["node", "--experimental-transform-types", "--disable-warning=ExperimentalWarning", "src/standalone/wasm-builder.ts"]
