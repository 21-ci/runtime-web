// Runtime connection: which 21 Cloud Runtime this console drives (GET/PUT/DELETE /api/runtime).
//
// Embedded mode (the console runs as an App on rt): the runtime is the node it runs on, reached through the
// operator SDK bindings; nothing to configure, PUT/DELETE answer 409 mode_embedded.
// Standalone mode (src/standalone/): a `RuntimeConnector` holds the control-API URL and the operator token
// server-side, sealed at rest. The token never leaves the server: no view carries it.

import type { Deps } from "../app.ts";
import { Runtime, RuntimeError } from "./client.ts";

export type RuntimeMode = "standalone" | "embedded";
export type RuntimeStatus = "ok" | "unreachable" | "unauthorized" | "unconfigured";

/** Body of GET/PUT/DELETE /api/runtime. `connected`: a runtime is attached (its health is `status`). */
export interface RuntimeView {
  connected: boolean;
  url?: string;
  version?: string;
  status: RuntimeStatus;
  /** RFC 3339 time of the last health check. */
  checkedAt?: string;
  mode: RuntimeMode;
}

/** Standalone connection store + health check. */
export interface RuntimeConnector {
  /** Current view; health is re-checked at most every few seconds. */
  view(): Promise<RuntimeView>;
  /** Validates url + token against the runtime, then stores them. Throws AppError on a refused connection. */
  connect(url: unknown, token: unknown): Promise<RuntimeView>;
  /** Forgets the stored connection (the runtime and its tenants are untouched). */
  disconnect(): Promise<RuntimeView>;
}

/** Health of the node an embedded console runs on, read through the operator binding. */
export async function embeddedView(deps: Pick<Deps, "rtctl" | "now">): Promise<RuntimeView> {
  const checkedAt = new Date(deps.now()).toISOString();
  if (!deps.rtctl) return { connected: false, status: "unconfigured", mode: "embedded" };
  try {
    const v = await new Runtime(deps.rtctl).op().runtimeVersion();
    return { connected: true, version: v.version, status: "ok", checkedAt, mode: "embedded" };
  } catch (e) {
    const status = e instanceof RuntimeError && (e.status === 401 || e.status === 403) ? "unauthorized" : "unreachable";
    return { connected: true, status, checkedAt, mode: "embedded" };
  }
}
