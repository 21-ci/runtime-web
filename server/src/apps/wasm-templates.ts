// Starter projects for the non-JS WebAssembly templates: one hello-world per language, each a complete project the
// builder (standalone/wasm-builder.ts) compiles into a wasi:http/incoming-handler component. JS templates live in
// templates.ts. `{{SLUG}}` is replaced with the app's slug.

import type { WasmLanguage } from "./wasm-build.ts";

export interface WasmProject {
  language: WasmLanguage;
  /** The file the build starts from, and the one the editor opens. */
  entry: string;
  files: Record<string, string>;
}

const PYTHON = `# Python handler compiled to a WebAssembly component (componentize-py, wasi:http/incoming-handler).
from wit_world import exports
from wit_world.imports import types
from wit_world.imports.types import Ok


class IncomingHandler(exports.IncomingHandler):
    def handle(self, request: types.IncomingRequest, response_out: types.ResponseOutparam) -> None:
        response = types.OutgoingResponse(types.Fields.from_list([("content-type", b"text/plain; charset=utf-8")]))
        response.set_status_code(200)
        body = response.body()
        types.ResponseOutparam.set(response_out, Ok(response))
        stream = body.write()
        stream.blocking_write_and_flush(b"Hello from {{SLUG}} (Python)!\\n")
        stream.__exit__(None, None, None)
        types.OutgoingBody.finish(body, None)
`;

const RUST_CARGO = `[package]
name = "app"
version = "0.1.0"
edition = "2021"

# Built offline against the crates the builder ships: wstd, wasip2, wit-bindgen, serde, serde_json.
[dependencies]
wstd = "0.6"
`;

const RUST = `// Rust handler compiled to a WebAssembly component (wasm32-wasip2, wstd).
use wstd::http::{Body, Request, Response};

#[wstd::http_server]
async fn main(_request: Request<Body>) -> Result<Response<Body>, wstd::http::Error> {
    Ok(Response::new("Hello from {{SLUG}} (Rust)!\\n".into()))
}
`;

const C = `// C handler compiled to a WebAssembly component (wasi-sdk, wit-bindgen): wasi:http/incoming-handler.
#include "handler.h"
#include <string.h>

void exports_wasi_http_incoming_handler_handle(exports_wasi_http_incoming_handler_own_incoming_request_t request,
                                               exports_wasi_http_incoming_handler_own_response_outparam_t response_out) {
  wasi_http_types_incoming_request_drop_own(request);

  wasi_http_types_own_fields_t headers = wasi_http_types_constructor_fields();
  wasi_http_types_own_response_outparam_t out = response_out;
  wasi_http_types_own_outgoing_response_t response = wasi_http_types_constructor_outgoing_response(headers);
  wasi_http_types_method_outgoing_response_set_status_code(wasi_http_types_borrow_outgoing_response(response), 200);

  wasi_http_types_own_outgoing_body_t body;
  wasi_http_types_method_outgoing_response_body(wasi_http_types_borrow_outgoing_response(response), &body);

  wasi_http_types_result_own_outgoing_response_error_code_t result;
  result.is_err = false;
  result.val.ok = response;
  wasi_http_types_static_response_outparam_set(out, &result);

  wasi_io_streams_own_output_stream_t stream;
  wasi_http_types_method_outgoing_body_write(wasi_http_types_borrow_outgoing_body(body), &stream);
  static const char msg[] = "Hello from {{SLUG}} (C)!\\n";
  handler_list_u8_t text = {(uint8_t *)msg, sizeof(msg) - 1};
  wasi_io_streams_stream_error_t err;
  wasi_io_streams_method_output_stream_blocking_write_and_flush(wasi_io_streams_borrow_output_stream(stream), &text, &err);
  wasi_io_streams_output_stream_drop_own(stream);
  wasi_http_types_static_outgoing_body_finish(body, NULL, NULL);
}
`;

const CPP = `// C++ handler compiled to a WebAssembly component (wasi-sdk, wit-bindgen): wasi:http/incoming-handler.
extern "C" {
#include "handler.h"
}
#include <string>

extern "C" void exports_wasi_http_incoming_handler_handle(exports_wasi_http_incoming_handler_own_incoming_request_t request,
                                                          exports_wasi_http_incoming_handler_own_response_outparam_t response_out) {
  wasi_http_types_incoming_request_drop_own(request);

  wasi_http_types_own_fields_t headers = wasi_http_types_constructor_fields();
  wasi_http_types_own_outgoing_response_t response = wasi_http_types_constructor_outgoing_response(headers);
  wasi_http_types_method_outgoing_response_set_status_code(wasi_http_types_borrow_outgoing_response(response), 200);

  wasi_http_types_own_outgoing_body_t body;
  wasi_http_types_method_outgoing_response_body(wasi_http_types_borrow_outgoing_response(response), &body);

  wasi_http_types_result_own_outgoing_response_error_code_t result;
  result.is_err = false;
  result.val.ok = response;
  wasi_http_types_static_response_outparam_set(response_out, &result);

  wasi_io_streams_own_output_stream_t stream;
  wasi_http_types_method_outgoing_body_write(wasi_http_types_borrow_outgoing_body(body), &stream);
  static const std::string msg = "Hello from {{SLUG}} (C++)!\\n";
  handler_list_u8_t text = {(uint8_t *)msg.data(), msg.size()};
  wasi_io_streams_stream_error_t err;
  wasi_io_streams_method_output_stream_blocking_write_and_flush(wasi_io_streams_borrow_output_stream(stream), &text, &err);
  wasi_io_streams_output_stream_drop_own(stream);
  wasi_http_types_static_outgoing_body_finish(body, NULL, NULL);
}
`;

const GO = `// Go handler compiled to a WebAssembly component (TinyGo, wasi-http-go): net/http on wasi:http/incoming-handler.
package main

import (
	"fmt"
	"net/http"

	_ "github.com/ydnar/wasi-http-go/wasihttp"
)

func init() {
	http.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("content-type", "text/plain; charset=utf-8")
		fmt.Fprintf(w, "Hello from {{SLUG}} (Go)! %s %s\\n", r.Method, r.URL.Path)
	})
}

// main is required by the compiler and never runs: the handler is registered above.
func main() {}
`;

const PROJECTS: Record<string, WasmProject> = {
  "wasm-python-hello": { language: "python", entry: "app.py", files: { "app.py": PYTHON } },
  "wasm-rust-src-hello": { language: "rust", entry: "src/main.rs", files: { "Cargo.toml": RUST_CARGO, "src/main.rs": RUST } },
  "wasm-c-hello": { language: "c", entry: "app.c", files: { "app.c": C } },
  "wasm-cpp-hello": { language: "cpp", entry: "app.cpp", files: { "app.cpp": CPP } },
  "wasm-go-hello": { language: "go", entry: "main.go", files: { "main.go": GO } },
};

export const WASM_SOURCE_TEMPLATES: readonly string[] = Object.keys(PROJECTS);

export function renderWasmProject(name: string, slug: string): WasmProject | undefined {
  const p = PROJECTS[name];
  if (p === undefined) return undefined;
  return { language: p.language, entry: p.entry, files: Object.fromEntries(Object.entries(p.files).map(([k, v]) => [k, v.replaceAll("{{SLUG}}", slug)])) };
}
