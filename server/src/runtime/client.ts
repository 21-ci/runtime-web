// Typed control-API client over RtCtl. `Runtime`
// holds no credential; `.op()` is the operator scope (binding rtctl-op),
// `.as(key)` a tenant key scope (binding rtctl-tenant via the relay).
import { rethrowBudget } from "../jobs/budget.ts";
import type * as T from "./types.ts";
import { CHUNK, type CtlReq, type CtlRes, type RtCtl, type WireReq, type WireRes } from "./types.ts";

/** Non-2xx from the control API, or a binding refusal (x-rt-reason). */
export class RuntimeError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: unknown = {},
    /** Seconds from Retry-After, if any. */
    readonly retryAfter?: number,
  ) {
    super(`runtime: ${status} ${code}: ${message}`);
    this.name = "RuntimeError";
  }
}

/** Transport failure (SDK unreachable, binding_upstream). */
export class RuntimeUnavailable extends Error {
  constructor(message: string) {
    super(`runtime: unavailable: ${message}`);
    this.name = "RuntimeUnavailable";
  }
}

/** The control API did not answer within the call deadline. */
export class RuntimeTimeout extends RuntimeUnavailable {
  constructor(message: string) {
    super(`timeout: ${message}`);
    this.name = "RuntimeTimeout";
  }
}

/** A hung binding would otherwise hold the request until the task wall limit. */
export const DEFAULT_RUNTIME_TIMEOUT_MS = 10_000;
/** PUT live runs SQL migrations (node budget 60 s); the task's 30 s wall is the real limit. */
export const LIVE_TIMEOUT_MS = 25_000;

const STATUS_TEXT: Record<number, string> = {
  400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 409: "Conflict",
  412: "Precondition Failed", 413: "Payload Too Large", 422: "Unprocessable Entity",
  429: "Too Many Requests", 500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable",
};

export function decodeError(res: CtlRes): RuntimeError {
  const ra = res.headers["retry-after"];
  const n = ra !== undefined && /^\d+$/.test(ra) ? Number(ra) : undefined;
  const reason = res.headers["x-rt-reason"];
  const b = res.body as { error?: { code?: unknown; message?: unknown; details?: unknown } } | null;
  if (b && typeof b === "object" && b.error && typeof b.error.code === "string" && b.error.code) {
    return new RuntimeError(res.status, b.error.code, String(b.error.message ?? ""), b.error.details ?? {}, n);
  }
  if (reason) return new RuntimeError(res.status, reason, typeof res.body === "string" ? res.body : reason, {}, n);
  return new RuntimeError(res.status, `http_${res.status}`, STATUS_TEXT[res.status] ?? "error", {}, n);
}

export const isRuntimeError = (e: unknown): e is RuntimeError => e instanceof RuntimeError;
export const isNotFound = (e: unknown) => isRuntimeError(e) && e.status === 404;
export const isBusy = (e: unknown) =>
  isRuntimeError(e) && e.status === 503 && (e.code === "queue_timeout" || e.code === "overloaded");
export const isThrottled = (e: unknown) =>
  isRuntimeError(e) && e.status === 429 && ["rate_limited", "build_quota", "queue_full"].includes(e.code);
export const isDisabled = (e: unknown) => isRuntimeError(e) && e.status === 503 && e.code === "control_disabled";
export const isUnavailable = (e: unknown) => e instanceof RuntimeUnavailable;

const seg = encodeURIComponent;
const svc = (id: string) => `/v1/services/${seg(id)}`;
const ver = (id: string, v: number) => `${svc(id)}/versions/${v}`;
const cur = (cursor?: string) => (cursor ? { cursor } : undefined);

export interface FromUrlBody {
  url: string;
  /** Expected sha256 (hex) of the archive; the runtime refuses a mismatch. */
  sha256?: string;
  /** Credentials for the archive's host. The runtime drops them on a cross-origin redirect and never stores them. */
  headers?: Record<string, string>;
  strip_components?: number;
  subdir?: string;
  compile?: "eager";
  activate?: "after_build" | null;
  meta?: { git?: { sha: string; ref?: string; repo?: string; author?: string; message?: string } };
}

/** Body of a 2xx result plus its ETag. */
export interface WithEtag<V> {
  value: V;
  etag: string;
}

export interface RtDependency {
  name: string;
  version: string;
  ecosystem: "npm" | "jsr" | "url";
  direct: boolean;
  parents: string[];
  integrity?: string;
}
export interface RtPublicBlock {
  reason: string;
  level: "low" | "medium" | "high";
  since: number;
}

export class Scoped {
  constructor(
    private readonly send: (req: CtlReq) => Promise<CtlRes>,
    private readonly timeoutMs = DEFAULT_RUNTIME_TIMEOUT_MS,
  ) {}

  private deadline(req: CtlReq, atLeastMs: number): Promise<CtlRes> {
    if (!(this.timeoutMs > 0)) return this.send(req);
    const ms = Math.max(this.timeoutMs, atLeastMs);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RuntimeTimeout(`${req.method} ${req.path} after ${ms} ms`)), ms);
    });
    return Promise.race([this.send(req), expired]).finally(() => clearTimeout(timer));
  }

  /** Raw call: returns the response on 2xx, throws RuntimeError otherwise. */
  async raw(req: CtlReq, atLeastMs = 0): Promise<CtlRes> {
    let res: CtlRes;
    try {
      res = await this.deadline(req, atLeastMs);
    } catch (e) {
      rethrowBudget(e);
      if (e instanceof RuntimeError || e instanceof RuntimeUnavailable) throw e;
      throw new RuntimeUnavailable(`${req.method} ${req.path}: ${(e as Error)?.message ?? String(e)}`);
    }
    if (res.status === 502 && res.headers["x-rt-reason"] === "binding_upstream") {
      throw new RuntimeUnavailable(`${req.method} ${req.path}: binding_upstream`);
    }
    if (res.status < 200 || res.status > 299) throw decodeError(res);
    return res;
  }

  /**
   * Cluster control call: returns the runtime's answer for every status (the caller maps errors 1:1 and needs the
   * Location header of a 307 not_leader); only transport failures throw.
   */
  async clusterRaw(req: CtlReq): Promise<CtlRes> {
    let res: CtlRes;
    try {
      res = await this.deadline(req, 0);
    } catch (e) {
      rethrowBudget(e);
      if (e instanceof RuntimeError || e instanceof RuntimeUnavailable) throw e;
      throw new RuntimeUnavailable(`${req.method} ${req.path}: ${(e as Error)?.message ?? String(e)}`);
    }
    if (res.status === 502 && res.headers["x-rt-reason"] === "binding_upstream") {
      throw new RuntimeUnavailable(`${req.method} ${req.path}: binding_upstream`);
    }
    return res;
  }

  // cluster (operator)
  clusterView = () => this.clusterRaw({ method: "GET", path: "/v1/cluster" });
  clusterCreate = (b: unknown) => this.clusterRaw({ method: "POST", path: "/v1/cluster", body: b });
  clusterJoin = (b: unknown) => this.clusterRaw({ method: "POST", path: "/v1/cluster/join", body: b });
  clusterLeave = () => this.clusterRaw({ method: "POST", path: "/v1/cluster/leave" });
  clusterNodes = () => this.clusterRaw({ method: "GET", path: "/v1/cluster/nodes" });
  clusterPatchNode = (id: string, b: unknown) =>
    this.clusterRaw({ method: "PUT", path: `/v1/cluster/nodes/${seg(id)}`, body: b });
  clusterRemoveNode = (id: string) => this.clusterRaw({ method: "DELETE", path: `/v1/cluster/nodes/${seg(id)}` });
  clusterJoinToken = (b: unknown) => this.clusterRaw({ method: "POST", path: "/v1/cluster/join-tokens", body: b });
  clusterSettings = (b: unknown) => this.clusterRaw({ method: "PUT", path: "/v1/cluster/settings", body: b });
  clusterTransfer = (b: unknown) => this.clusterRaw({ method: "POST", path: "/v1/cluster/leader/transfer", body: b });
  clusterPromote = (b: unknown) => this.clusterRaw({ method: "POST", path: "/v1/cluster/promote", body: b });
  clusterEvents = (limit?: number) =>
    this.clusterRaw({ method: "GET", path: "/v1/cluster/events", query: limit === undefined ? undefined : { limit } });

  async call<V>(req: CtlReq, atLeastMs = 0): Promise<V> {
    return (await this.raw(req, atLeastMs)).body as V;
  }

  private async tagged<V extends { etag?: string }>(req: CtlReq): Promise<WithEtag<V>> {
    const res = await this.raw(req);
    const value = res.body as V;
    return { value, etag: res.headers["etag"] ?? value?.etag ?? "" };
  }

  // tenants (operator)
  createTenant = (b: T.TenantCreate) => this.call<T.Tenant>({ method: "POST", path: "/v1/tenants", body: b });
  listTenants = (cursor?: string) =>
    this.call<T.Page<T.Tenant>>({ method: "GET", path: "/v1/tenants", query: cur(cursor) });
  getTenant = (t: string) => this.call<T.Tenant>({ method: "GET", path: `/v1/tenants/${seg(t)}` });
  updateTenant = (t: string, b: T.TenantPatch) =>
    this.call<T.Tenant>({ method: "PATCH", path: `/v1/tenants/${seg(t)}`, body: b });
  deleteTenant = (t: string, purge = false) =>
    this.call<null>({ method: "DELETE", path: `/v1/tenants/${seg(t)}`, query: purge ? { purge: 1 } : undefined });
  createTenantKey = (t: string, b: T.KeyCreate) =>
    this.call<T.KeyCreated>({ method: "POST", path: `/v1/tenants/${seg(t)}/keys`, body: keyBody(b) });
  revokeTenantKey = (t: string, k: string) =>
    this.call<null>({ method: "DELETE", path: `/v1/tenants/${seg(t)}/keys/${seg(k)}` });
  tenantUsage = (t: string) => this.call<T.Usage[]>({ method: "GET", path: `/v1/tenants/${seg(t)}/usage` });
  listPlans = () => this.call<T.Plan[]>({ method: "GET", path: "/v1/plans" });
  runtimeVersion = () => this.call<T.VersionInfo>({ method: "GET", path: "/v1/version" });

  // self
  me = () => this.call<T.Me>({ method: "GET", path: "/v1/me" });
  limits = () => this.call<T.Limits>({ method: "GET", path: "/v1/limits" });
  planUsage = () => this.call<T.PlanUsage>({ method: "GET", path: "/v1/usage" });
  /** Operator only. The runtime holds the count and is the only side that reports it (telemetry.enabled decides). */
  putConsoleTelemetry = (users: number) => this.call<unknown>({ method: "PUT", path: "/v1/telemetry/console", body: { users } });
  telemetryPreview = () => this.call<{ sending: boolean }>({ method: "GET", path: "/v1/telemetry/preview" });

  // dependencies and public block (tenant)
  versionDependencies = (s: string, v: number) =>
    this.call<{ items: RtDependency[] }>({ method: "GET", path: `${ver(s, v)}/dependencies` });
  putPublicBlock = (s: string, b: RtPublicBlock) =>
    this.call<unknown>({ method: "PUT", path: `${svc(s)}/public-block`, body: b });
  deletePublicBlock = (s: string) => this.call<null>({ method: "DELETE", path: `${svc(s)}/public-block` });

  // keys (tenant)
  listKeys = () => this.call<T.Key[]>({ method: "GET", path: "/v1/keys" });
  createKey = (b: T.KeyCreate) => this.call<T.KeyCreated>({ method: "POST", path: "/v1/keys", body: keyBody(b) });
  revokeKey = (k: string) => this.call<null>({ method: "DELETE", path: `/v1/keys/${seg(k)}` });

  // projects
  listProjects = (cursor?: string) =>
    this.call<T.Page<T.Project>>({ method: "GET", path: "/v1/projects", query: cur(cursor) });
  getProject = (p: string) => this.call<T.Project>({ method: "GET", path: `/v1/projects/${seg(p)}` });
  getProjectEnvironments = (p: string) =>
    this.call<T.ProjectEnvironments>({ method: "GET", path: `/v1/projects/${seg(p)}/environments` });
  createProject = (b: T.ProjectCreate) => this.call<T.Project>({ method: "POST", path: "/v1/projects", body: b });
  addProjectEnvironment = (p: string, name: string) =>
    this.call<T.ProjectEnvironments>({ method: "POST", path: `/v1/projects/${seg(p)}/environments`, body: { name } });
  updateProject = (p: string, b: T.ProjectPatch) =>
    this.call<T.Project>({ method: "PATCH", path: `/v1/projects/${seg(p)}`, body: b });
  deleteProject = (p: string) => this.call<null>({ method: "DELETE", path: `/v1/projects/${seg(p)}` });

  // services
  listServices = (f: T.ServiceFilter = {}) =>
    this.call<T.Page<T.Service>>({ method: "GET", path: "/v1/services", query: { ...f } });
  getService = (s: string) => this.tagged<T.Service>({ method: "GET", path: svc(s) });
  createService = (b: T.ServiceCreate) => this.call<T.Service>({ method: "POST", path: "/v1/services", body: b });
  patchService = (s: string, b: T.ServicePatch, ifMatch: string) =>
    this.call<T.Service>({ method: "PATCH", path: svc(s), body: b, headers: ifMatchH(ifMatch) });
  deleteService = (s: string, keepData = false) =>
    this.call<null>({ method: "DELETE", path: svc(s), query: keepData ? { keep_data: 1 } : undefined });

  // versions
  /** body: source text (or base64 with contentType ending ";base64"). */
  uploadVersion = (s: string, body: string, contentType: string, o: T.UploadOpts = {}) =>
    this.call<T.Version>({
      method: "POST",
      path: `${svc(s)}/versions`,
      query: { activate: o.activate ? 1 : undefined, compile: o.compile },
      body,
      contentType,
    });
  /**
   * The runtime fetches the archive itself: the console cannot relay one over the SDK's RPC cap.
   * Answers 202 with build_state "fetching" before any download, so it needs no long deadline. Poll getVersion.
   * A replay returns the first body, except after a node restart, which can make a second version.
   */
  fromUrl = (s: string, b: FromUrlBody, idempotencyKey: string) =>
    this.call<T.Version>({ method: "POST", path: `${svc(s)}/versions/from-url`, body: b, headers: { "idempotency-key": idempotencyKey } });
  getVersion = (s: string, v: number) => this.call<T.Version>({ method: "GET", path: ver(s, v) });
  listVersions = (s: string) => this.call<T.Version[]>({ method: "GET", path: `${svc(s)}/versions` });
  versionSource = async (s: string, v: number) => {
    const res = await this.raw({ method: "GET", path: `${ver(s, v)}/source` });
    return { body: res.body, encoding: res.encoding, contentType: res.headers["content-type"] ?? "" };
  };
  rebuild = (s: string, v: number) => this.call<T.Version>({ method: "POST", path: `${ver(s, v)}/rebuild` });
  /** Pending SQL migrations run inside this call, so it may take longer than a read. */
  setLive = (s: string, version: number, ifMatch = "") =>
    this.call<T.Service & { migrations_applied?: string[] }>(
      { method: "PUT", path: `${svc(s)}/live`, body: { version }, headers: ifMatchH(ifMatch) },
      LIVE_TIMEOUT_MS,
    );
  /** Answers once the switch row exists; poll getSwitch. A concurrent flip is 409 switch_in_progress, never queued. */
  setLiveAsync = (s: string, b: { version: number; close_sockets?: boolean; migrate?: boolean }, ifMatch: string) =>
    this.call<T.Switch>({ method: "PUT", path: `${svc(s)}/live`, query: { async: 1 }, body: b, headers: ifMatchH(ifMatch) });
  /** A preview: a separate, isolated service the node deletes at its expiry. */
  createScratch = (b: T.ScratchCreate) => this.call<T.Service>({ method: "POST", path: "/v1/scratch", body: b });
  // read-only data browser: needs a key holding data:read
  dataTables = (s: string) => this.call<T.DataTables>({ method: "GET", path: `${svc(s)}/data/tables` });
  dataQuery = (s: string, b: T.DataQuery) => this.call<T.DataResult>({ method: "POST", path: `${svc(s)}/data/query`, body: b });
  dataKv = (s: string, q: T.DataListQuery) => this.call<T.Page<unknown>>({ method: "GET", path: `${svc(s)}/data/kv`, query: { ...q } });
  dataKvGet = (s: string, keyB64: string) => this.call<Record<string, unknown>>({ method: "GET", path: `${svc(s)}/data/kv/${seg(keyB64)}` });
  dataBlobs = (s: string, q: T.DataListQuery) => this.call<T.Page<unknown>>({ method: "GET", path: `${svc(s)}/data/blobs`, query: { ...q } });
  // app bundles
  createBundle = (s: string) => this.call<T.BundleState>({ method: "POST", path: `${svc(s)}/bundle` });
  importBundle = (q: T.ImportQuery, idempotencyKey: string, base64?: string) =>
    this.call<T.ImportResult>({
      method: "POST",
      path: "/v1/services/import",
      query: { ...q },
      headers: { "idempotency-key": idempotencyKey },
      ...(base64 === undefined ? {} : { body: base64, contentType: "application/zstd;base64" }),
    });
  /** Runs the pending migrations on a copy of the data; changes nothing. */
  liveDryRun = (s: string, version: number) =>
    this.call<{ pending_migrations?: string[] }>({ method: "PUT", path: `${svc(s)}/live`, body: { version, dry_run: true } }, LIVE_TIMEOUT_MS);
  migrations = (s: string) => this.call<T.Migrations>({ method: "GET", path: `${svc(s)}/migrations` });

  // branches and switches
  createBranch = (s: string, b: { name: string; copy_data?: boolean; expires_at?: number }, idempotencyKey: string) =>
    this.call<T.Branch>({ method: "POST", path: `${svc(s)}/branches`, body: b, headers: { "idempotency-key": idempotencyKey } });
  listBranches = async (s: string) => {
    const b = await this.call<T.Branch[] | { items: T.Branch[] }>({ method: "GET", path: `${svc(s)}/branches` });
    return Array.isArray(b) ? b : b.items;
  };
  switchTo = (s: string, b: T.SwitchBody, ifMatch = "") =>
    this.call<T.Switch>({ method: "POST", path: `${svc(s)}/switch`, body: b, headers: ifMatchH(ifMatch) });
  listSwitches = (s: string, q: { limit?: number; cursor?: string } = {}) =>
    this.call<T.Page<T.Switch>>({ method: "GET", path: `${svc(s)}/switches`, query: q });
  getSwitch = (s: string, id: string) => this.call<T.Switch>({ method: "GET", path: `${svc(s)}/switches/${seg(id)}` });
  rollbackSwitch = (s: string, id: string, ifMatch: string) =>
    this.call<T.Switch>({ method: "POST", path: `${svc(s)}/switches/${seg(id)}/rollback`, headers: ifMatchH(ifMatch) });

  // logs (polled; SDK results cannot stream)
  logs = (s: string, q: T.LogQuery = {}) =>
    this.call<T.Page<T.LogLine>>({ method: "GET", path: `${svc(s)}/logs`, query: { ...q } });

  // env, secrets
  getEnv = (s: string) => this.call<Record<string, string>>({ method: "GET", path: `${svc(s)}/env` });
  putEnv = (s: string, env: Record<string, string>) =>
    this.call<Record<string, string>>({ method: "PUT", path: `${svc(s)}/env`, body: env });
  listSecrets = (s: string) => this.call<T.SecretName[]>({ method: "GET", path: `${svc(s)}/secrets` });
  putSecret = (s: string, name: string, value: string) =>
    this.call<null>({ method: "PUT", path: `${svc(s)}/secrets/${seg(name)}`, body: { value } });
  deleteSecret = (s: string, name: string) =>
    this.call<null>({ method: "DELETE", path: `${svc(s)}/secrets/${seg(name)}` });
  putSecretRef = (s: string, name: string, b: { path: string; field: string }) =>
    this.call<T.SecretRefResult>({ method: "PUT", path: `${svc(s)}/secrets/${seg(name)}/ref`, body: b });
  deleteSecretRef = (s: string, name: string) =>
    this.call<null>({ method: "DELETE", path: `${svc(s)}/secrets/${seg(name)}/ref` });
  syncSecrets = (s: string) => this.call<unknown>({ method: "POST", path: `${svc(s)}/secrets/sync` });
  getDataEvents = (s: string) => this.call<T.DataEvents>({ method: "GET", path: `${svc(s)}/data-events` });
  putDataEvents = (s: string, b: T.DataEventsConfig) =>
    this.call<T.DataEvents>({ method: "PUT", path: `${svc(s)}/data-events`, body: b });
  deleteDataEvents = (s: string) => this.call<null>({ method: "DELETE", path: `${svc(s)}/data-events` });

  // schedules
  listSchedules = (s: string) => this.call<T.Schedule[]>({ method: "GET", path: `${svc(s)}/schedules` });
  listOnceSchedules = (s: string, cursor?: string) =>
    this.call<T.Page<T.OnceSchedule>>({
      method: "GET",
      path: `${svc(s)}/schedules/once`,
      query: { limit: 200, cursor },
    });
  createSchedule = (s: string, b: T.ScheduleBody) =>
    this.call<T.Schedule>({ method: "POST", path: `${svc(s)}/schedules`, body: b });
  updateSchedule = (s: string, id: string, b: T.ScheduleBody) =>
    this.call<T.Schedule>({ method: "PATCH", path: `${svc(s)}/schedules/${seg(id)}`, body: b });
  deleteSchedule = (s: string, id: string) =>
    this.call<null>({ method: "DELETE", path: `${svc(s)}/schedules/${seg(id)}` });

  // queue
  queueStats = (s: string) => this.call<T.QueueStats>({ method: "GET", path: `${svc(s)}/queue` });
  enqueue = (s: string, b: T.EnqueueBody) =>
    this.call<{ id: string }>({ method: "POST", path: `${svc(s)}/queue`, body: b });
  listDLQ = (s: string) => this.call<{ items: T.DLQItem[] }>({ method: "GET", path: `${svc(s)}/dlq` });
  purgeDLQ = (s: string) => this.call<null>({ method: "DELETE", path: `${svc(s)}/dlq` });
  redriveDLQ = (s: string) => this.call<{ redriven: number }>({ method: "POST", path: `${svc(s)}/dlq/redrive` });

  // hosts, stats, events
  listHosts = (s: string) => this.call<T.Host[]>({ method: "GET", path: `${svc(s)}/hosts` });
  putHost = (s: string, h: string) => this.call<T.Host>({ method: "PUT", path: `${svc(s)}/hosts/${seg(h)}` });
  deleteHost = (s: string, h: string) => this.call<null>({ method: "DELETE", path: `${svc(s)}/hosts/${seg(h)}` });
  stats = (s: string, window?: string, step?: string) =>
    this.call<unknown>({ method: "GET", path: `${svc(s)}/stats`, query: { window, step } });
  events = (s: string, cursor?: string) =>
    this.call<T.Page<T.Event>>({ method: "GET", path: `${svc(s)}/events`, query: cur(cursor) });

  // node (operator)
  nodeStatus = () => this.call<T.NodeStatus>({ method: "GET", path: "/v1/node/status" });
  nodeConfig = () => this.call<unknown>({ method: "GET", path: "/v1/node/config" });
  putNodeConfig = (b: T.NodeConfigUpdate) =>
    this.call<T.NodeConfigApplied>({ method: "PUT", path: "/v1/node/config", body: b });
  nodeEngines = () => this.call<T.EnginesView>({ method: "GET", path: "/v1/node/engines" });
  putNodeEngine = (e: T.EngineName, b: T.EngineUpdate) =>
    this.call<T.EngineView>({ method: "PUT", path: `/v1/node/engines/${e}`, body: b });
  nodeCache = () => this.call<unknown>({ method: "GET", path: "/v1/node/cache" });
  nodeScheduler = () => this.call<unknown>({ method: "GET", path: "/v1/node/scheduler" });
  drainNode = () => this.call<null>({ method: "POST", path: "/v1/node/drain" });
  nodeSeries = (range: string) => this.call<T.NodeSeries>({ method: "GET", path: "/v1/node/series", query: { range } });
  /** All tenants. The binding strips x-rt-tenant, so a caller filters by each row's `tenant`. */
  nodeStats = (q: T.NodeStatsQuery) => this.call<T.Page<T.NodeStatsItem>>({ method: "GET", path: "/v1/node/stats", query: { ...q } });
  nodeEvents = (q: { after?: string | undefined; kinds?: string | undefined; limit?: number | undefined }) =>
    this.call<T.Page<T.NodeEvent>>({ method: "GET", path: "/v1/node/events", query: { ...q } });
  // Backups: only these. Download and delete are outside the console's binding.
  listBackups = (q: { cursor?: string | undefined; limit?: number | undefined }) =>
    this.call<T.Page<T.Backup>>({ method: "GET", path: "/v1/node/backups", query: { ...q } });
  backupStatus = () => this.call<T.BackupStatus>({ method: "GET", path: "/v1/node/backups/status" });
  createBackup = () => this.call<{ id: string; state: string }>({ method: "POST", path: "/v1/node/backups" });
}

function ifMatchH(v: string): Record<string, string> | undefined {
  return v ? { "if-match": v } : undefined;
}

/** Drop empty project_ids/environments: absent = unrestricted, [] = nothing. */
function keyBody(b: T.KeyCreate): T.KeyCreate {
  const out: T.KeyCreate = { ...b };
  if (!out.project_ids?.length) delete out.project_ids;
  if (!out.environments?.length) delete out.environments;
  return out;
}

export class Runtime {
  private readonly timeoutMs: number;
  constructor(
    private readonly ctl: RtCtl,
    opts: { timeoutMs?: number } = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? ctl.timeoutMs ?? DEFAULT_RUNTIME_TIMEOUT_MS;
  }
  op(): Scoped {
    return new Scoped((r) => this.ctl.op(r), this.timeoutMs);
  }
  as(key: string): Scoped {
    return new Scoped((r) => this.ctl.tenant(key, r), this.timeoutMs);
  }
}

// ---- real RtCtl over the rtctl operator SDK ----

type SdkFn = (arg?: unknown) => Promise<unknown>;
export type SdkHandle = Record<string, SdkFn>;

function fn(h: SdkHandle, name: string): SdkFn {
  const f = h[name];
  if (!f) throw new RuntimeUnavailable(`rtctl.${name} missing`);
  return f;
}

function toWire(req: CtlReq): WireReq {
  const query: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.query ?? {})) {
    if (v === undefined || v === "" || v === false) continue;
    query[k] = v === true ? "1" : String(v);
  }
  const w: WireReq = { method: req.method, path: req.path };
  if (Object.keys(query).length) w.query = query;
  if (req.headers) w.headers = req.headers;
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "string") {
      w.body = req.body;
      w.contentType = req.contentType ?? "text/plain";
    } else {
      w.body = JSON.stringify(req.body);
      w.contentType = req.contentType ?? "application/json";
    }
  }
  return w;
}

/** Parse a wire body: JSON when the content type says so, text otherwise. */
export function fromWire(w: WireRes, body: string | undefined): CtlRes {
  const ct = w.headers["content-type"] ?? "";
  let parsed: unknown = body ?? null;
  if (body !== undefined && body !== "" && w.encoding !== "base64" && /\bjson\b/.test(ct)) {
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = body;
    }
  }
  if (body === "" || w.status === 204) parsed = null;
  const res: CtlRes = { status: w.status, headers: w.headers, body: parsed };
  if (w.encoding) res.encoding = w.encoding;
  return res;
}

let seq = 0;
function chunkId(random: (n: number) => Uint8Array): string {
  const b = random(12);
  return `c${(seq++).toString(36)}_${Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("")}`;
}

/** RtCtl over `sdk("rtctl")`. Splits request bodies and joins response bodies over CHUNK. */
export function sdkRtCtl(h: SdkHandle, random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): RtCtl {
  const run = async (name: "op" | "tenant", req: CtlReq, key?: string): Promise<CtlRes> => {
    const w = toWire(req);
    if (key !== undefined) w.key = key;
    if (w.body !== undefined && w.body.length > CHUNK) {
      const id = chunkId(random);
      const parts = Math.ceil(w.body.length / CHUNK);
      for (let i = 0; i < parts; i++) {
        await fn(h, "put")({ id, index: i, data: w.body.slice(i * CHUNK, (i + 1) * CHUNK) });
      }
      delete w.body;
      w.bodyRef = { id, parts };
    }
    const res = (await fn(h, name)(w)) as WireRes;
    let body = res.body;
    if (res.chunked) {
      const out: string[] = [];
      for (let i = 0; i < res.chunked.parts; i++) {
        out.push(((await fn(h, "get")({ id: res.chunked.id, index: i })) as { data: string }).data);
      }
      body = out.join("");
    }
    return fromWire(res, body);
  };
  return {
    op: (req) => run("op", req),
    tenant: (key, req) => run("tenant", req, key),
  };
}
