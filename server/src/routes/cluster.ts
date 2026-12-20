// Instance-admin cluster proxy (/api/admin/cluster*): validates bodies with the contract limits, forwards to the
// runtime's /v1/cluster* control API, maps runtime errors 1:1 (status + code) and audits successful mutations.
// Join tokens are never logged, audited or cached.

import type { Deps } from "../app.ts";
import { auditIn } from "../audit/audit.ts";
import { authOf, requireSession } from "../auth/middleware.ts";
import { dbOf } from "../auth/types.ts";
import { AppError, invalid } from "../http/errors.ts";
import { json, noContent, readJson } from "../http/json.ts";
import type { RequestContext, Router } from "../http/router.ts";
import { rtOf } from "../keys/keys.ts";
import { decodeError } from "../runtime/client.ts";
import { withRuntimeErrors } from "../runtime/errors.ts";
import type { CtlRes } from "../runtime/types.ts";

const ROLES = ["voter", "replica", "witness"];
const MAX_TOKEN = 4096;
const TOKEN_RE = /^[A-Za-z0-9._~-]+$/;
const ADDR_RE = /^(?:\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?)(?::(\d{1,5}))?$/;
const TEXT_MAX = 128;

type Fields = Record<string, string>;
type Body = Record<string, unknown>;

function object(b: unknown): Body {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw invalid({ body: "expected an object" });
  return b as Body;
}

const isInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);

function addr(v: unknown, field: string, errs: Fields, required: boolean): string | undefined {
  if (v === undefined || v === null) {
    if (required) errs[field] = "required";
    return undefined;
  }
  if (typeof v !== "string" || v.length === 0 || v.length > 260) {
    errs[field] = "must be a host or host:port";
    return undefined;
  }
  const m = ADDR_RE.exec(v);
  if (!m || (m[1] !== undefined && (Number(m[1]) < 1 || Number(m[1]) > 65535))) {
    errs[field] = "must be a host or host:port";
    return undefined;
  }
  return v;
}

function text(v: unknown, field: string, errs: Fields, required = false): string | undefined {
  if (v === undefined || v === null) {
    if (required) errs[field] = "required";
    return undefined;
  }
  if (typeof v !== "string" || (required && !v) || v.length > TEXT_MAX) {
    errs[field] = `must be a string up to ${TEXT_MAX} characters`;
    return undefined;
  }
  return v;
}

function priority(v: unknown, errs: Fields): number | undefined {
  if (v === undefined) return undefined;
  if (!isInt(v) || v < 0 || v > 100) {
    errs.priority = "must be an integer 0..100";
    return undefined;
  }
  return v;
}

function role(v: unknown, errs: Fields, required: boolean): string | undefined {
  if (v === undefined) {
    if (required) errs.role = "required";
    return undefined;
  }
  if (typeof v !== "string" || !ROLES.includes(v)) {
    errs.role = "must be voter, replica or witness";
    return undefined;
  }
  return v;
}

function timing(v: unknown, field: string, errs: Fields): number | undefined {
  if (v === undefined) return undefined;
  if (!isInt(v) || v < 1 || v > 3_600_000) {
    errs[field] = "must be a positive integer";
    return undefined;
  }
  return v;
}

function bool(v: unknown, field: string, errs: Fields): boolean | undefined {
  if (v === undefined) return undefined;
  if (typeof v !== "boolean") {
    errs[field] = "must be a boolean";
    return undefined;
  }
  return v;
}

/** Keeps only the defined entries, so unknown and absent fields never reach the runtime. */
function pick(o: Record<string, unknown>): Body {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

function done(errs: Fields): void {
  if (Object.keys(errs).length) throw invalid(errs);
}

export function parseCreate(raw: unknown): Body {
  const b = object(raw);
  const e: Fields = {};
  const out = pick({
    name: text(b.name, "name", e, true),
    advertise_addr: addr(b.advertise_addr, "advertise_addr", e, true),
    region: text(b.region, "region", e),
    zone: text(b.zone, "zone", e),
    priority: priority(b.priority, e),
  });
  done(e);
  return out;
}

export function parseJoin(raw: unknown): Body {
  const b = object(raw);
  const e: Fields = {};
  let token: string | undefined;
  if (typeof b.token !== "string" || !b.token) e.token = "required";
  else if (b.token.length > MAX_TOKEN) e.token = "too long";
  else if (!TOKEN_RE.test(b.token)) e.token = "invalid characters";
  else token = b.token;
  const out = pick({
    token,
    address: addr(b.address, "address", e, false),
    advertise_addr: addr(b.advertise_addr, "advertise_addr", e, true),
    region: text(b.region, "region", e),
    zone: text(b.zone, "zone", e),
    priority: priority(b.priority, e),
  });
  done(e);
  return out;
}

export function parseNodePatch(raw: unknown): Body {
  const b = object(raw);
  const e: Fields = {};
  let weight: number | undefined;
  if (b.weight !== undefined) {
    if (!isInt(b.weight) || b.weight < 0 || b.weight > 100) e.weight = "must be an integer 0..100";
    else weight = b.weight;
  }
  const out = pick({
    priority: priority(b.priority, e),
    weight,
    role: role(b.role, e, false),
    region: text(b.region, "region", e),
    zone: text(b.zone, "zone", e),
    drain: bool(b.drain, "drain", e),
  });
  done(e);
  return out;
}

export function parseSettings(raw: unknown): Body {
  const b = object(raw);
  const e: Fields = {};
  const out = pick({
    expose_heartbeat: bool(b.expose_heartbeat, "expose_heartbeat", e),
    heartbeat_ms: timing(b.heartbeat_ms, "heartbeat_ms", e),
    election_timeout_ms: timing(b.election_timeout_ms, "election_timeout_ms", e),
    auto_failover: bool(b.auto_failover, "auto_failover", e),
    auto_failback: bool(b.auto_failback, "auto_failback", e),
  });
  done(e);
  return out;
}

export function parseJoinToken(raw: unknown): Body {
  const b = object(raw);
  const e: Fields = {};
  let ttl: number | undefined;
  if (b.ttl_secs !== undefined) {
    if (!isInt(b.ttl_secs) || b.ttl_secs < 1 || b.ttl_secs > 86_400) e.ttl_secs = "must be 1..86400";
    else ttl = b.ttl_secs;
  }
  const out = pick({ role: role(b.role, e, true), ttl_secs: ttl });
  done(e);
  return out;
}

/** Operator-typed identifiers: `node_id` (and the promote confirmation) pass through byte for byte. */
function parseNodeRef(raw: unknown, withConfirm: boolean): Body {
  const b = object(raw);
  const e: Fields = {};
  const node_id = text(b.node_id, "node_id", e, true);
  const confirm = withConfirm ? text(b.confirm, "confirm", e, true) : undefined;
  done(e);
  return pick({ node_id, confirm });
}

export function parseEventsLimit(raw: string | null): number | undefined {
  if (raw === null) return undefined;
  if (!/^\d{1,3}$/.test(raw)) throw invalid({ limit: "must be an integer 1..500" });
  const n = Number(raw);
  if (n < 1 || n > 500) throw invalid({ limit: "must be an integer 1..500" });
  return n;
}

/** 2xx answers pass through; every other runtime answer keeps its status, code and details (`not_leader` is a 503 whose `details.leader_id` names the leader; redirects are never followed or relayed). */
function failure(res: CtlRes): Response {
  const err = decodeError(res);
  const details = err.details && typeof err.details === "object" && !Array.isArray(err.details) && Object.keys(err.details).length
    ? (err.details as Record<string, unknown>)
    : undefined;
  const bare = err.message.replace(/^runtime: \d+ [a-z_0-9]+: /, "");
  throw new AppError(res.status >= 300 && res.status < 400 ? 502 : res.status, err.code, bare || err.code, details);
}

export function registerCluster(r: Router, deps: Deps): void {
  const s = (h: Parameters<typeof requireSession>[1]) => requireSession(deps, withRuntimeErrors(h), { admin: true });
  const op = () => rtOf(deps).op();
  const ok = (res: CtlRes, status = res.status, headers?: HeadersInit) =>
    res.status >= 200 && res.status <= 299 ? json(res.body ?? {}, status, headers) : failure(res);

  const audit = async (ctx: RequestContext, action: string, target: string, detail: Record<string, unknown>) => {
    const { user } = authOf(ctx);
    await auditIn(await dbOf(deps), deps.now(), { orgId: null, actor: { userId: user.id }, action, target, detail });
  };
  /** Runs a mutation; the audit row is written only when the runtime accepted it. */
  const mutate = async (
    ctx: RequestContext,
    action: string,
    target: string,
    detail: Record<string, unknown>,
    call: () => Promise<CtlRes>,
    respond: (res: CtlRes) => Response,
  ): Promise<Response> => {
    const res = await call();
    if (res.status < 200 || res.status > 299) return failure(res);
    await audit(ctx, action, target, detail);
    return respond(res);
  };

  const id = (ctx: RequestContext) => ctx.params.id ?? "";
  const servicePath = (ctx: RequestContext) => `/v1/services/${encodeURIComponent(id(ctx))}`;
  const migrationPath = (ctx: RequestContext) => `${servicePath(ctx)}/cluster/migrations/${encodeURIComponent(ctx.params.mid ?? "")}`;

  r.get("/api/admin/cluster/ingress", s(async () => ok(await op().clusterRaw({ method: "GET", path: "/v1/cluster/ingress" }))));
  r.get("/api/admin/cluster/performance", s(async () => ok(await op().clusterRaw({ method: "GET", path: "/v1/cluster/performance" }))));
  r.put("/api/admin/cluster/ingress", s(async (ctx) => {
    const raw: unknown = await readJson(ctx.req);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new AppError(400, "invalid_request", "expected an object");
    const b = raw as Body;
    if (Object.keys(b).some((key) => !["node_id", "enabled", "generation"].includes(key))
      || typeof b.node_id !== "string" || !b.node_id.trim() || b.node_id.length > TEXT_MAX
      || typeof b.enabled !== "boolean"
      || typeof b.generation !== "number" || !Number.isSafeInteger(b.generation) || b.generation < 0) {
      throw new AppError(400, "invalid_request", "expected node_id, enabled and a non-negative safe generation");
    }
    const body = { node_id: b.node_id, enabled: b.enabled, generation: b.generation };
    return mutate(ctx, "cluster.ingress.update", b.node_id, { enabled: b.enabled, generation: b.generation },
      () => op().clusterRaw({ method: "PUT", path: "/v1/cluster/ingress", body }), (res) => ok(res));
  }));
  r.get("/api/admin/cluster/placements", s(async () => ok(await op().clusterRaw({ method: "GET", path: "/v1/cluster/placements" }))));
  r.get("/api/admin/services/:id/cluster/migrations", s(async (ctx) => ok(await op().clusterRaw({ method: "GET", path: `${servicePath(ctx)}/cluster/migrations` }))));
  r.get("/api/admin/services/:id/cluster/migrations/:mid", s(async (ctx) => ok(await op().clusterRaw({ method: "GET", path: migrationPath(ctx) }))));
  r.post("/api/admin/services/:id/cluster/migrations", s(async (ctx) => {
    const b = object(await readJson(ctx.req));
    const errs: Fields = {};
    text(b.to, "to", errs, true);
    for (const key of ["include_queues", "handoff", "dry_run"]) if (b[key] !== undefined) bool(b[key], key, errs);
    for (const key of ["drain_timeout_ms", "max_hold_ms", "max_lag_bytes"]) {
      if (b[key] !== undefined && (typeof b[key] !== "number" || !Number.isSafeInteger(b[key]) || Number(b[key]) < 0)) errs[key] = "must be a non-negative safe integer";
    }
    done(errs);
    const body = pick(Object.fromEntries(["to", "include_queues", "handoff", "dry_run", "drain_timeout_ms", "max_hold_ms", "max_lag_bytes"].map((k) => [k, b[k]])));
    return mutate(ctx, b.dry_run === true ? "app.migration.check" : "app.migration.start", id(ctx), { to: b.to }, () => op().clusterRaw({ method: "POST", path: `${servicePath(ctx)}/cluster/migrations`, body }), (x) => ok(x));
  }));
  const audited = { abort: "app.migration.abort", rollback: "app.migration.rollback" } as const;
  for (const action of ["abort", "rollback"] as const) {
    r.post(`/api/admin/services/:id/cluster/migrations/:mid/${action}`, s(async (ctx) =>
      mutate(ctx, audited[action], id(ctx), { migration: ctx.params.mid }, () => op().clusterRaw({ method: "POST", path: `${migrationPath(ctx)}/${action}` }), (x) => ok(x)),
    ));
  }
  r.put("/api/admin/services/:id/placement", s(async (ctx) => {
    const b = object(await readJson(ctx.req));
    const errs: Fields = {};
    if (b.pinned !== undefined) bool(b.pinned, "pinned", errs);
    if (b.standbys !== undefined && (!Array.isArray(b.standbys) || !b.standbys.every((v) => typeof v === "string" && v.length > 0))) errs.standbys = "must be an array of node IDs";
    done(errs);
    const body = pick({ standbys: b.standbys, pinned: b.pinned });
    return mutate(ctx, "app.placement.update", id(ctx), { fields: Object.keys(body) }, () => op().clusterRaw({ method: "PUT", path: `${servicePath(ctx)}/placement`, body }), (x) => ok(x));
  }));

  r.get("/api/admin/cluster", s(async () => ok(await op().clusterView())));

  r.post("/api/admin/cluster", s(async (ctx) => {
    const b = parseCreate(await readJson(ctx.req));
    return mutate(ctx, "cluster.create", "cluster", { name: b.name }, () => op().clusterCreate(b), (x) => ok(x));
  }));

  r.post("/api/admin/cluster/join", s(async (ctx) => {
    const b = parseJoin(await readJson(ctx.req));
    // The token itself is never recorded.
    return mutate(ctx, "cluster.join", "cluster", { advertise_addr: b.advertise_addr }, () => op().clusterJoin(b), (x) => ok(x, 202));
  }));

  r.post("/api/admin/cluster/leave", s(async (ctx) =>
    mutate(ctx, "cluster.leave", "cluster", {}, () => op().clusterLeave(), (x) => ok(x)),
  ));

  r.get("/api/admin/cluster/nodes", s(async () => ok(await op().clusterNodes())));

  r.put("/api/admin/cluster/nodes/:id", s(async (ctx) => {
    const b = parseNodePatch(await readJson(ctx.req));
    return mutate(ctx, "cluster.node.update", id(ctx), { fields: Object.keys(b) }, () => op().clusterPatchNode(id(ctx), b), (x) => ok(x));
  }));

  r.delete("/api/admin/cluster/nodes/:id", s(async (ctx) =>
    mutate(ctx, "cluster.node.remove", id(ctx), {}, () => op().clusterRemoveNode(id(ctx)), () => noContent()),
  ));

  r.post("/api/admin/cluster/join-tokens", s(async (ctx) => {
    const b = parseJoinToken(await readJson(ctx.req));
    return mutate(
      ctx,
      "cluster.token.issue",
      "cluster",
      { role: b.role, ttl_secs: b.ttl_secs ?? null },
      () => op().clusterJoinToken(b),
      (x) => ok(x, x.status, { "cache-control": "no-store" }),
    );
  }));

  r.put("/api/admin/cluster/settings", s(async (ctx) => {
    const b = parseSettings(await readJson(ctx.req));
    return mutate(ctx, "cluster.settings.update", "cluster", { fields: Object.keys(b) }, () => op().clusterSettings(b), (x) => ok(x));
  }));

  r.post("/api/admin/cluster/leader/transfer", s(async (ctx) => {
    const b = parseNodeRef(await readJson(ctx.req), false);
    return mutate(ctx, "cluster.leader.transfer", String(b.node_id), {}, () => op().clusterTransfer(b), (x) => ok(x));
  }));

  r.post("/api/admin/cluster/promote", s(async (ctx) => {
    const b = parseNodeRef(await readJson(ctx.req), true);
    return mutate(ctx, "cluster.promote", String(b.node_id), {}, () => op().clusterPromote(b), (x) => ok(x));
  }));

  r.get("/api/admin/cluster/events", s(async (ctx) => ok(await op().clusterEvents(parseEventsLimit(ctx.url.searchParams.get("limit"))))));
}
