// Apps on the runtime. Every call acts with the org's
// hidden default key (sealed in orgs.default_key_sealed, design §6) through
// `Runtime.as(key)`. A slug held by another tenant is invisible to that key and so
// 404. No resolve cache: each request is its own task.

import { removeLinkOf } from "../git/links.ts";
import { removePreviewsOf } from "../git/previews.ts";
import type { Deps } from "../app.ts";
import { AppError, conflict, invalid, notFound } from "../http/errors.ts";
import { Runtime, RuntimeError, type Scoped } from "../runtime/client.ts";
import type * as T from "../runtime/types.ts";
import { parseTcpPorts } from "../runtime/tcp-ports.ts";
import { can, type Action, type Subject } from "../authz/policy.ts";
import { authorize } from "../orgs/members.ts";
import { defaultKey, getOrg, type Org } from "../orgs/orgs.ts";
import { dbOf } from "../auth/types.ts";
import type { AppLookup } from "../domains/types.ts";
import { removeAppDomains } from "../domains/domains.ts";
import type { Actor } from "../orgs/common.ts";
import { rethrowBudget } from "../jobs/budget.ts";
import { deleteRollups, HOUR_STEP_S, readRollups } from "../metrics/rollups.ts";
import { mapRuntimeError, rt } from "../runtime/errors.ts";
import { checkBundle, MAX_FILE_BYTES, unpack } from "./source.ts";
import { appIndexDelete, appIndexPut } from "./index-table.ts";
import { renderTemplate, renderWasmJsTemplate, WASM_RUST_TEMPLATE } from "./templates.ts";
import { RUST_HELLO_WASM_B64 } from "./wasm-rust-hello.ts";
import { renderWasmProject } from "./wasm-templates.ts";
import { WasmBuildError, type WasmBuildRequest, type WasmLanguage } from "./wasm-build.ts";
import { writeIcon } from "./icons.ts";

const RATE_RULES_MAX = 32;
const RATE_RULE_FIELDS = new Set(["path", "methods", "rps", "burst", "by"]);
const RATE_MAX = 1_000_000;

/** The shape only, mapped to field errors a form can show. The runtime holds the path grammar and has the last word. */
function parseRateRules(raw: unknown, fields: Record<string, string>): unknown[] {
  if (!Array.isArray(raw) || raw.length > RATE_RULES_MAX) {
    fields["ingress.rate_rules"] = "out_of_range";
    return [];
  }
  return raw.map((r: unknown, i) => {
    const at = `ingress.rate_rules[${i}]`;
    const o = (r ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(o)) if (!RATE_RULE_FIELDS.has(k)) fields[`${at}.${k}`] = "unknown";
    if (typeof o.path !== "string" || !o.path.startsWith("/") || new TextEncoder().encode(o.path).length > 256) fields[`${at}.path`] = "invalid_format";
    if (!(Number.isInteger(o.rps) && (o.rps as number) >= 1 && (o.rps as number) <= RATE_MAX)) fields[`${at}.rps`] = "out_of_range";
    if (o.burst !== undefined && !(Number.isInteger(o.burst) && (o.burst as number) >= 0 && (o.burst as number) <= RATE_MAX)) fields[`${at}.burst`] = "out_of_range";
    if (o.by !== undefined && o.by !== "service" && o.by !== "ip") fields[`${at}.by`] = "not_one_of";
    if (o.methods !== undefined && !(Array.isArray(o.methods) && o.methods.length <= 16 && o.methods.every((m) => typeof m === "string"))) fields[`${at}.methods`] = "invalid_format";
    return o;
  });
}

/** Clock seams (tests replace sleep with a fake-clock tick). */
export const timing = {
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  buildPollMs: 500,
  /** Max build polls per save (fetch budget is 50 per task). */
  buildPolls: 36,
};

export const SLUG_TAKEN_MESSAGE = "This app name is taken on this runtime";

export interface Resolved {
  id: string;
  slug: string;
  project: string;
  environment: string;
}

export interface OrgCtx {
  deps: Deps;
  org: Org;
  sub: Subject;
  actor: Actor;
  cli: Scoped;
}

export async function orgClient(deps: Deps, org: Org): Promise<Scoped> {
  const unavailable = () => new AppError(502, "runtime_unavailable", "runtime unavailable");
  if (!deps.rtctl) throw unavailable();
  const key = await defaultKey(deps, org.id).catch(() => {
    throw unavailable();
  });
  return new Runtime(deps.rtctl).as(key);
}

export async function resolve(c: OrgCtx, slug: string): Promise<Resolved> {
  const page = await rt(() => c.cli.listServices({ slug }));
  const s = page.items.find((x) => x.slug === slug);
  if (!s) throw notFound();
  return { id: s.id, slug: s.slug, project: s.project, environment: s.environment };
}

/** Resolves slug and checks `a` on its project. */
export async function appFor(c: OrgCtx, slug: string, a: Action): Promise<Resolved> {
  const app = await resolve(c, slug);
  authorize(c.sub, a, app.project);
  return app;
}

// ---- views ----

export const quoteEtag = (e: string) => (!e || e.startsWith('"') ? e : `"${e}"`);
export const ifMatch = (req: Request) => quoteEtag((req.headers.get("if-match") ?? "").trim().replace(/^W\//, ""));

export function summary(s: T.Service) {
  return {
    slug: s.slug, name: s.name, project: s.project, environment: s.environment, live_version: s.live_version,
    status: { build_state: s.status.build_state, tier: s.status.tier, last_error: s.status.last_error },
  };
}

function limitSource(requested: unknown, effective: unknown): "plan" | "service" | "profile" {
  let service = false;
  if (effective && typeof effective === "object") {
    for (const v of Object.values(effective as Record<string, { source?: unknown }>)) {
      const src = v && typeof v === "object" ? String(v.source ?? "") : "";
      if (src === "plan" || src.startsWith("plan:")) return "plan";
      if (src === "service") service = true;
    }
  }
  const req = requested && typeof requested === "object" && Object.keys(requested).length > 0;
  return service || req ? "service" : "profile";
}

/**
 * Public URL of an App: https://<slug>.<apps host>/ (the node's routing.base_domain). Without an apps origin
 * (development only) the runtime's relative /s/<slug>/.
 */
export function appUrl(runtimeUrl: string, slug: string): string {
  if (runtimeUrl) {
    const u = new URL(runtimeUrl);
    return `${u.protocol}//${slug}.${u.host}/`;
  }
  return `/s/${slug}/`;
}

/** A branch's identity: its slug is always `<parent>-br-<name>`. */
function branchOf(s: T.Service): { name: string; parent: string } | null {
  const name = (s as T.Branch).scratch?.name;
  const suffix = `-br-${name}`;
  return name && s.slug.endsWith(suffix) ? { name, parent: s.slug.slice(0, -suffix.length) } : null;
}

export function appView(s: T.Service, etag: string, runtimeUrl: string) {
  const requested = s.limits === undefined || s.limits === null ? null : s.limits;
  const e = etag || s.etag;
  return {
    ...summary(s),
    id: s.id,
    etag: e,
    runtime: s.runtime, profile: s.profile, access: s.access,
    branch: branchOf(s),
    url: appUrl(runtimeUrl, s.slug),
    scaling: s.scaling ?? null, ingress: s.ingress ?? null, egress: s.egress ?? null,
    call: s.call ?? null, triggers: s.triggers ?? null,
    status: { ...summary(s).status, inflight: s.status.inflight, admission: s.status.admission },
    limits: { requested, effective: s.effective ?? {}, source: limitSource(requested, s.effective) },
  };
}

// ---- CRUD ----

export async function listApps(c: OrgCtx, project: string, environment: string) {
  if (project) authorize(c.sub, "app.read", project);
  const out: ReturnType<typeof summary>[] = [];
  const f: T.ServiceFilter = {};
  if (project) f.project = project;
  if (environment) f.environment = environment;
  for (let i = 0; i < 50; i++) {
    const page = await rt(() => c.cli.listServices(f));
    for (const s of page.items) if (can(c.sub, "app.read", s.project)) out.push(summary(s));
    if (!page.next_cursor) break;
    f.cursor = page.next_cursor;
  }
  return out;
}

export async function getApp(c: OrgCtx, slug: string) {
  const app = await appFor(c, slug, "app.read");
  return rt(() => c.cli.getService(app.id));
}

export async function createApp(c: OrgCtx, b: { project: string; environment: string; slug: string; template: string; name?: string }) {
  authorize(c.sub, "app.create", b.project);
  if (b.template === WASM_RUST_TEMPLATE) return createWith(c, b, "wasm", RUST_HELLO_WASM_B64, "application/wasm;base64");
  const js = renderWasmJsTemplate(b.template, b.slug);
  const project: WasmProject | undefined = js !== undefined ? { language: "js", entry: WASM_ENTRY, files: { [WASM_ENTRY]: js } } : renderWasmProject(b.template, b.slug);
  if (project !== undefined) {
    const { component } = await buildWasm(c, project);
    return createWith(c, b, "wasm", toBase64(component), "application/wasm;base64", project);
  }
  const src = renderTemplate(b.template, b.slug);
  if (src === undefined) throw invalid({ template: "not_one_of" });
  return createWith(c, b, "deno", src, "application/typescript");
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The editor's source project of a wasm app, keyed by service id: the runtime keeps only the compiled component. */
const wasmSrcKey = (id: string) => `wasm-src:${id}`;
const WASM_ENTRY = "app.js";

/** A saved project; records written before multi-language builds hold one JS `source`. */
interface WasmSrcRecord { version: number; language?: WasmLanguage; entry?: string; files?: Record<string, string>; source?: string }
type WasmProject = Pick<WasmBuildRequest, "language" | "files"> & { entry: string };

function wasmRecord(r: WasmSrcRecord | null | undefined): (WasmProject & { version: number }) | null {
  if (!r) return null;
  if (r.files) return { version: r.version, language: r.language ?? "js", entry: r.entry ?? WASM_ENTRY, files: r.files };
  return r.source === undefined ? null : { version: r.version, language: "js", entry: WASM_ENTRY, files: { [WASM_ENTRY]: r.source } };
}

function wasmStored(version: number, p: WasmProject): WasmSrcRecord {
  return { version, language: p.language, entry: p.entry, files: p.files };
}

/** Languages this console can build; a console with only a JS build says so. */
export function wasmLanguages(deps: Deps): readonly WasmLanguage[] {
  return deps.wasmBuild ? (deps.wasmLanguages ?? ["js"]) : [];
}

/** Compiles a project to a component. 501 when this console cannot (embedded mode, or not that language); 422 when the source does not build. */
async function buildWasm(c: OrgCtx, p: WasmProject): Promise<{ component: Uint8Array; logs: string }> {
  const build = c.deps.wasmBuild;
  if (!build) throw new AppError(501, "wasm_build_unavailable", "this console cannot build WebAssembly; run the standalone console or upload a built component");
  if (!wasmLanguages(c.deps).includes(p.language)) throw new AppError(501, "wasm_build_unavailable", `this console cannot build ${p.language} components`);
  try {
    return await build({ language: p.language, entry: p.entry, files: p.files });
  } catch (e) {
    if (e instanceof WasmBuildError) throw new AppError(422, "build_failed", e.message, { reason: "build_failed", message: e.message, logs: e.logs });
    throw e;
  }
}

/** A WebAssembly component: the runtime validates it, this only stops a file that is plainly something else. */
export async function createWasmApp(c: OrgCtx, b: { project: string; environment: string; slug: string; name?: string }, bytes: Uint8Array) {
  authorize(c.sub, "app.create", b.project);
  const magic = [0, 0x61, 0x73, 0x6d];
  if (!magic.every((m, i) => bytes[i] === m)) throw invalid({ file: "not_wasm" });
  return createWith(c, b, "wasm", toBase64(bytes), "application/wasm;base64");
}

async function createWith(c: OrgCtx, b: { project: string; environment: string; slug: string; name?: string }, runtime: "deno" | "wasm", src: string, contentType: string, wasmSource?: WasmProject) {
  const envs = await rt(() => c.cli.getProjectEnvironments(b.project));
  // Items are `{name, services}` objects (runtime v0.1.1); accept bare strings too.
  const names = (envs.environments as unknown[]).map((e) => (typeof e === "string" ? e : String((e as { name?: unknown })?.name ?? "")));
  if (!names.includes(b.environment)) throw invalid({ environment: "not_one_of" });
  let svc: T.Service;
  try {
    svc = await rt(() => c.cli.createService({ slug: b.slug, runtime, project: b.project, environment: b.environment, ...(b.name ? { name: b.name } : {}) }));
  } catch (e) {
    if (e instanceof AppError && e.code === "slug_taken") throw conflict("slug_taken", SLUG_TAKEN_MESSAGE);
    throw e;
  }
  try {
    const v = await rt(() => c.cli.uploadVersion(svc.id, src, contentType, { activate: true, compile: "eager" }));
    await recordAuthor(c, svc.id, v.version);
    if (wasmSource !== undefined) await c.deps.storage.kv.set(wasmSrcKey(svc.id), wasmStored(v.version, wasmSource));
  } catch (e) {
    // Do not leave an empty app holding the slug: delete it now, or queue the delete for scheduled().
    await c.cli.deleteService(svc.id).catch(async (d: unknown) => {
      console.error("apps: cleanup after failed upload", String(d));
      await c.deps.storage.db.run(
        "INSERT OR IGNORE INTO pending_service_deletes (service_id, tenant_id, attempts, next_at) VALUES (?, ?, 0, ?)",
        [svc.id, c.org.tenantId, c.deps.now()],
      );
    });
    throw e;
  }
  await appIndexPut(c.deps.storage.db, { orgId: c.org.id, slug: svc.slug, serviceId: svc.id });
  return rt(() => c.cli.getService(svc.id));
}

const ACCESS = ["public", "key", "internal"];

/** Validates and maps an AppPatch body to a runtime ServicePatch. */
export function toServicePatch(b: Record<string, unknown>): T.ServicePatch {
  const fields: Record<string, string> = {};
  const out: Record<string, unknown> = {};
  if ("name" in b) out.name = b.name;
  if ("profile" in b) out.profile = b.profile;
  if (b.access !== undefined) {
    if (!ACCESS.includes(String(b.access))) fields.access = "not_one_of";
    out.access = b.access;
  }
  for (const k of ["egress", "limits"] as const) if (b[k] !== undefined) out[k] = b[k];
  if (b.egress && typeof b.egress === "object" && !Array.isArray(b.egress)) {
    const egress = b.egress as Record<string, unknown>;
    if (egress.tcp_ports !== undefined) parseTcpPorts(egress.tcp_ports, "egress.tcp_ports");
  }
  if (b.scaling !== undefined) {
    const sc = b.scaling as { min_instances?: unknown; max_instances?: unknown };
    if (!sc || typeof sc !== "object" || Array.isArray(sc)) fields.scaling = "invalid_format";
    else {
      const min = typeof sc.min_instances === "number" ? sc.min_instances : undefined;
      const max = typeof sc.max_instances === "number" ? sc.max_instances : undefined;
      if (min !== undefined && min < 0) fields["scaling.min_instances"] = "out_of_range";
      if (max !== undefined && max < 1) fields["scaling.max_instances"] = "out_of_range";
      if (min !== undefined && max !== undefined && min >= 0 && max >= 1 && min > max) fields["scaling.min_instances"] = "out_of_range";
    }
    out.scaling = b.scaling;
  }
  if (b.ingress !== undefined) {
    const ig = (b.ingress ?? {}) as { methods?: unknown; path_prefixes?: unknown; ip_allow?: unknown; rate_limit?: unknown; rate_rules?: unknown };
    const ip = Array.isArray(ig.ip_allow) ? ig.ip_allow : [];
    ip.forEach((v, i) => {
      if (typeof v !== "string" || !isCidr(v)) fields[`ingress.ip_allow[${i}]`] = "invalid_format";
    });
    const ing: Record<string, unknown> = {};
    if (Array.isArray(ig.methods) && ig.methods.length) ing.allowed_methods = ig.methods;
    if (Array.isArray(ig.path_prefixes) && ig.path_prefixes.length) ing.allow_paths = ig.path_prefixes;
    if (ip.length) ing.ip_allow = ip;
    if (ig.rate_limit !== undefined && ig.rate_limit !== null) ing.rate_limit = ig.rate_limit;
    if (ig.rate_rules !== undefined && ig.rate_rules !== null) {
      const rules = parseRateRules(ig.rate_rules, fields);
      if (rules.length) ing.rate_rules = rules;
    }
    out.ingress = ing;
  }
  if (b.call !== undefined) {
    const cl = (b.call ?? {}) as { allowed_callers?: unknown };
    out.call = { allowed_callers: Array.isArray(cl.allowed_callers) ? cl.allowed_callers : [] };
  }
  if (Object.keys(fields).length) throw invalid(fields);
  return out as T.ServicePatch;
}

export function isCidr(v: string): boolean {
  const m = /^(.+)\/(\d{1,3})$/.exec(v);
  if (!m) return false;
  const addr = m[1] as string;
  const bits = Number(m[2]);
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(addr)) return addr.split(".").every((o) => Number(o) <= 255 && String(Number(o)) === o) && bits <= 32;
  if (addr.includes(":") && /^[0-9a-fA-F:.]+$/.test(addr)) {
    const dbl = addr.split("::").length - 1;
    if (dbl > 1) return false;
    const groups = addr.split(":").filter((g) => g !== "");
    if (groups.some((g) => g.length > 4 && !g.includes("."))) return false;
    return (dbl === 1 ? groups.length < 8 : groups.length === 8) && bits <= 128;
  }
  return false;
}

export async function updateApp(c: OrgCtx, slug: string, patch: T.ServicePatch, etag: string) {
  const app = await appFor(c, slug, "app.update");
  if (!etag) throw new AppError(428, "precondition_required", "If-Match header required");
  const svc = await rt(() => c.cli.patchService(app.id, patch, etag));
  return svc;
}

const branchExists = () => new AppError(409, "branch_exists", "Delete this app's branches first.");

export async function deleteApp(c: OrgCtx, slug: string) {
  const app = await appFor(c, slug, "app.delete");
  // Domains first: removing them deletes the rows and queues runtime unmaps (retried by the domain
  // checker), so nothing is left pointing at a deleted service if a later step fails.
  // So branches are checked before them: the runtime refuses the delete, and the domains would be gone.
  try {
    if ((await c.cli.listBranches(app.id)).length > 0) throw branchExists();
    await removeAppDomains(c.deps, app.id, c.actor);
    await c.cli.deleteService(app.id);
  } catch (e) {
    if (e instanceof RuntimeError && e.code === "branch_exists") throw branchExists();
    throw mapRuntimeError(e);
  }
  await appIndexDelete(c.deps.storage.db, app.slug);
  await deleteRollups(c.deps.storage.db, app.id);
  await writeIcon(c.deps, c.org.id, app.slug, null);
  await removeLinkOf(c.deps, c.org.id, app.id);
  await removePreviewsOf(c.deps, c.org.id, c.org.tenantId, app.id);
  return app;
}

const DELETE_RETRY_BATCH = 20;
const DELETE_BASE_MS = 60_000;
const DELETE_MAX_MS = 6 * 3600_000;

export function serviceDeleteBackoff(attempts: number): number {
  return Math.min(DELETE_BASE_MS * 2 ** attempts, DELETE_MAX_MS);
}

/**
 * Retries queued deletes of services orphaned by a failed create (pending_service_deletes), with the
 * owning org's default key. A missing service or org counts as done. Called from scheduled().
 */
export async function retryPendingServiceDeletes(deps: Deps): Promise<number> {
  const db = deps.storage.db;
  const rows = await db.all<{ service_id: string; tenant_id: string; attempts: number }>(
    "SELECT service_id, tenant_id, attempts FROM pending_service_deletes WHERE next_at <= ? ORDER BY next_at LIMIT ?",
    [deps.now(), DELETE_RETRY_BATCH],
  );
  for (const r of rows) {
    const done = () => db.run("DELETE FROM pending_service_deletes WHERE service_id = ?", [r.service_id]);
    const o = await db.first<{ id: string }>("SELECT id FROM orgs WHERE tenant_id = ?", [r.tenant_id]);
    const org = o ? await getOrg(await dbOf(deps), o.id) : null;
    if (!org) {
      await done();
      continue;
    }
    try {
      const cli = await orgClient(deps, org);
      await rt(() => cli.deleteService(r.service_id));
      await done();
    } catch (e) {
      rethrowBudget(e);
      if (e instanceof AppError && e.status === 404) {
        await done();
        continue;
      }
      const attempts = r.attempts + 1;
      await db.run("UPDATE pending_service_deletes SET attempts = ?, next_at = ? WHERE service_id = ?", [
        attempts, deps.now() + serviceDeleteBackoff(attempts), r.service_id,
      ]);
    }
  }
  return rows.length;
}

// ---- code and versions ----

/** version: n, 0 for the live version, or "latest" for the newest saved one (the editor's draft base). */
export async function getFiles(c: OrgCtx, slug: string, version: number | "latest") {
  const app = await appFor(c, slug, "app.read");
  if (version === "latest") {
    const list = await rt(() => c.cli.listVersions(app.id));
    if (list.length === 0) {
      // Nothing pushed yet (a new branch): version 0 is a starter for the editor, stored only on save.
      const { value } = await rt(() => c.cli.getService(app.id));
      if (value.runtime === "wasm") {
        return wasmLanguages(c.deps).includes("js")
          ? { version: 0, entry: WASM_ENTRY, files: { [WASM_ENTRY]: renderWasmJsTemplate("wasm-js-hello", slug) ?? "" }, read_only: false, kind: "wasm-js" as const }
          : { version: 0, entry: "", files: {}, read_only: true, kind: "wasm" as const };
      }
      return { version: 0, entry: "main.ts", files: { "main.ts": renderTemplate("http", slug) ?? "" }, read_only: false, kind: "ts" as const };
    }
    version = Math.max(...list.map((v) => v.version));
  } else if (version === 0) {
    const { value } = await rt(() => c.cli.getService(app.id));
    if (value.live_version === null) throw notFound();
    version = value.live_version;
  }
  const n = version;
  // A version saved from the editor has its JS source on record; one uploaded as a built component does not.
  const own = wasmRecord(await c.deps.storage.kv.get<WasmSrcRecord>(wasmSrcKey(app.id)));
  if (own && own.version === n) return { version: n, entry: own.entry, files: own.files, read_only: false, kind: (own.language === "js" ? "wasm-js" : "wasm-src") as "wasm-js" | "wasm-src", language: own.language };
  const src = await rt(() => c.cli.versionSource(app.id, n));
  const body = typeof src.body === "string" ? src.body : JSON.stringify(src.body ?? "");
  return { version: n, ...unpack(body, src.contentType, src.encoding === "base64") };
}

interface Author { user_id: string; name: string }

function versionView(v: T.Version, live: number | null, author: Author | null) {
  return {
    version: v.version, build_state: v.build_state, live: live !== null && v.version === live,
    source_digest: v.source_digest, failure: v.failure, author, meta: v.meta ?? null, created_at: v.created_at,
  };
}

async function awaitBuild(c: OrgCtx, svcId: string, v: T.Version): Promise<T.Version> {
  for (let i = 0; (v.build_state === "pending" || v.build_state === "building"); i++) {
    if (i >= timing.buildPolls) throw conflict("build_timeout", "the build did not finish yet");
    await timing.sleep(timing.buildPollMs);
    v = await rt(() => c.cli.getVersion(svcId, v.version));
  }
  return v;
}

function buildFailed(v: T.Version): AppError {
  const f = v.failure;
  const details: Record<string, unknown> = { reason: f?.reason ?? "build_failed", message: f?.message ?? "build failed", version: v.version };
  if (f?.diagnostics !== undefined) details.diagnostics = f.diagnostics;
  return new AppError(422, "build_failed", f?.message || "build failed", details);
}

/**
 * Uploads files as a new version and waits for its eager build. Saving never changes the live version:
 * promote (PUT …/live) does. etag is the app's current etag; a mismatch means the app changed elsewhere.
 */
export async function saveFiles(c: OrgCtx, slug: string, entry: unknown, files: unknown, etag: string) {
  const app = await appFor(c, slug, "app.deploy");
  if (!etag) throw new AppError(428, "precondition_required", "If-Match header required");
  if (!files || typeof files !== "object" || Array.isArray(files)) throw invalid({ files: "required" });
  const f = checkBundle(typeof entry === "string" ? entry : "", files as Record<string, unknown>, MAX_FILE_BYTES);
  const { value: svc, etag: cur } = await rt(() => c.cli.getService(app.id));
  if (quoteEtag(cur || svc.etag) !== etag) throw conflict("stale", "changed elsewhere, reload");
  let up: T.Version;
  let wasmSource: WasmProject | undefined;
  if (svc.runtime === "wasm") {
    // The editor holds the project's source; it is compiled here and the component becomes the new version. An app
    // uploaded as a built component has no source on record and is edited as JS.
    const language = wasmRecord(await c.deps.storage.kv.get<WasmSrcRecord>(wasmSrcKey(app.id)))?.language ?? "js";
    if (language === "js" && (Object.keys(f.files).length !== 1 || f.files[WASM_ENTRY] === undefined)) throw invalid({ files: "wasm_single_file" });
    wasmSource = { language, entry: f.entry, files: f.files };
    const b64 = toBase64((await buildWasm(c, wasmSource)).component);
    up = await rt(() => c.cli.uploadVersion(app.id, b64, "application/wasm;base64", { compile: "eager" }));
  } else {
    const body = JSON.stringify({ entry: f.entry, files: f.files });
    up = await rt(() => c.cli.uploadVersion(app.id, body, "application/json", { compile: "eager" }));
  }
  up = await awaitBuild(c, app.id, up);
  if (up.build_state === "failed") throw buildFailed(up);
  await recordAuthor(c, app.id, up.version);
  if (wasmSource !== undefined) await c.deps.storage.kv.set(wasmSrcKey(app.id), wasmStored(up.version, wasmSource));
  const name = await userName(c, c.sub.userId);
  return { version: versionView(up, svc.live_version, { user_id: c.sub.userId, name }), etag: cur || svc.etag };
}

/** Records the caller as author of version v of service id (version_authors.app_slug holds the service id). */
async function recordAuthor(c: OrgCtx, id: string, v: number): Promise<void> {
  await c.deps.storage.db.run(
    "INSERT INTO version_authors (org_id, app_slug, version, user_id) VALUES (?, ?, ?, ?) ON CONFLICT (org_id, app_slug, version) DO UPDATE SET user_id = excluded.user_id",
    [c.org.id, id, String(v), c.sub.userId],
  );
}

async function userName(c: OrgCtx, id: string): Promise<string> {
  const u = await c.deps.storage.db.first<{ name: string }>("SELECT name FROM users WHERE id = ?", [id]);
  return u?.name ?? "";
}

export async function listVersions(c: OrgCtx, slug: string) {
  const app = await appFor(c, slug, "app.read");
  const { value: svc } = await rt(() => c.cli.getService(app.id));
  const list = await rt(() => c.cli.listVersions(app.id));
  // version_authors.app_slug holds the runtime service id (stable across slug reuse).
  const rows = await c.deps.storage.db.all<{ version: string; user_id: string; name: string | null }>(
    "SELECT va.version, va.user_id, u.name FROM version_authors va LEFT JOIN users u ON u.id = va.user_id WHERE va.org_id = ? AND va.app_slug = ?",
    [c.org.id, app.id],
  );
  const authors = new Map(rows.map((r) => [Number(r.version), { user_id: r.user_id, name: r.name ?? "" }]));
  return [...list].sort((a, b) => b.version - a.version).map((v) => versionView(v, svc.live_version, authors.get(v.version) ?? null));
}

export async function promote(c: OrgCtx, slug: string, version: number, etag: string) {
  const app = await appFor(c, slug, "app.deploy");
  if (!etag) throw new AppError(428, "precondition_required", "If-Match header required");
  const svc = await rt(() => c.cli.setLive(app.id, version, etag));
  return { live_version: version, etag: svc.etag, ...(svc.migrations_applied ? { migrations_applied: svc.migrations_applied } : {}) };
}

export async function migrations(c: OrgCtx, slug: string) {
  const app = await appFor(c, slug, "app.read");
  return rt(() => c.cli.migrations(app.id));
}

/** Runs what a promote of this version would on a copy of the data. A failure answers like a real promote. */
export async function promoteDryRun(c: OrgCtx, slug: string, version: number) {
  const app = await appFor(c, slug, "app.deploy");
  const out = await rt(() => c.cli.liveDryRun(app.id, version));
  return { pending_migrations: out.pending_migrations ?? [] };
}

const WEEK_MS = 7 * 86_400_000;

/** The week view reads the ring: the node's own figures end at 24 h. Per-hour counts, no week-wide percentile. */
export async function weekStats(c: OrgCtx, slug: string) {
  const app = await appFor(c, slug, "app.logs.read");
  const now = c.deps.now();
  const rows = await readRollups(c.deps.storage.db, app.id, HOUR_STEP_S, now - WEEK_MS, now);
  return { window: "7d", step_s: HOUR_STEP_S, series: rows.map((r) => ({ ts: r.ts, count: r.data.count ?? 0, errors: r.data.errors ?? 0 })), data_from: rows[0]?.ts ?? null };
}

export async function rebuild(c: OrgCtx, slug: string, v: number) {
  const app = await appFor(c, slug, "app.deploy");
  const rv = await rt(() => c.cli.rebuild(app.id, v));
  return versionView(rv, null, null);
}

export function logLine(l: T.LogLine) {
  const out: Record<string, unknown> = {
    seq: l.seq, ts: l.ts, level: l.level, version: l.version ?? null, task_id: l.task_id ?? null,
    trigger: l.trigger ?? null, kind: l.kind, msg: l.msg, truncated: l.truncated ?? false,
  };
  if (l.fields !== undefined) out.fields = l.fields;
  return out;
}

export async function buildLogs(c: OrgCtx, slug: string, v: number) {
  const app = await appFor(c, slug, "app.read");
  await rt(() => c.cli.getVersion(app.id, v)); // 404 for an unknown version
  const out: ReturnType<typeof logLine>[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 20; i++) {
    const q: T.LogQuery = { kind: "build", limit: 1000 };
    if (cursor) q.cursor = cursor;
    const page = await rt(() => c.cli.logs(app.id, q));
    for (const l of page.items) if (l.version === undefined || l.version === v) out.push(logLine(l));
    if (!page.next_cursor || page.next_cursor === cursor || page.items.length === 0) break;
    cursor = page.next_cursor;
  }
  return out;
}

// ---- export ----

/** Bytes per export hop (design §4: ≤ 192 KiB per SDK hop). */
export const EXPORT_CHUNK = 192 * 1024;
const EXPORT_HOPS = 40;

function bytesOf(res: T.CtlRes): Uint8Array {
  if (res.body === null || res.body === undefined) return new Uint8Array();
  const s = typeof res.body === "string" ? res.body : JSON.stringify(res.body);
  if (res.encoding === "base64") return Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
  return new TextEncoder().encode(s);
}

/** The size hint without a snapshot; null when refused or absent (a binding or SDK not yet updated): it is advisory. */
async function exportHint(c: OrgCtx, path: string): Promise<number | null> {
  try {
    const raw = (await c.cli.raw({ method: "HEAD", path })).headers["x-rt-size-hint"];
    return raw !== undefined && /^\d+$/.test(raw) ? Number(raw) : null;
  } catch (e) {
    rethrowBudget(e);
    return null;
  }
}

/**
 * Reads one data snapshot in Range hops: the first hop's ETag goes as If-Range on the others, so every
 * byte comes from that snapshot. A resumed hop answering anything but the next piece of it (a 200 is a
 * new snapshot, the tag having expired) fails the download rather than stitching two snapshots: bytes
 * already sent cannot be taken back, so starting over from zero is the browser's next request.
 * If the control API ignores Range and the whole snapshot exceeds one hop, answers 413 export_too_large.
 */
export async function exportData(c: OrgCtx, slug: string): Promise<{ first: Uint8Array; total: number | null; rest: () => AsyncGenerator<Uint8Array> }> {
  const app = await appFor(c, slug, "app.data.export");
  const path = `/v1/services/${encodeURIComponent(app.id)}/data/export`;
  const hop = (off: number, tag?: string) =>
    rt(() =>
      c.cli.raw({
        method: "GET",
        path,
        headers: { accept: "application/vnd.sqlite3", range: `bytes=${off}-${off + EXPORT_CHUNK - 1}`, ...(tag ? { "if-range": tag } : {}) },
      }),
    );
  const tooLarge = () => new AppError(413, "export_too_large", "the data snapshot is too large to download here", { cli: "21ci data export" });
  const maxBytes = EXPORT_CHUNK * EXPORT_HOPS;
  const hint = await exportHint(c, path);
  if (hint !== null && hint > maxBytes) throw tooLarge();
  const res = await hop(0);
  const first = bytesOf(res);
  if (res.status !== 206) {
    if (first.length > EXPORT_CHUNK) throw tooLarge();
    return { first, total: first.length, rest: async function* () {} };
  }
  const total = totalOf(res.headers["content-range"]);
  if (total === null || total > maxBytes) throw tooLarge();
  const tag = res.headers["etag"];
  if (first.length >= total) return { first, total, rest: async function* () {} };
  if (!tag || first.length === 0) throw new AppError(502, "runtime_unavailable", "runtime unavailable");
  return {
    first,
    total,
    rest: async function* () {
      let off = first.length;
      while (off < total) {
        const r = await hop(off, tag);
        const b = bytesOf(r);
        const range = /^bytes (\d+)-\d+\/(\d+)\s*$/.exec(r.headers["content-range"] ?? "");
        if (r.status !== 206 || r.headers["etag"] !== tag || Number(range?.[1]) !== off || Number(range?.[2]) !== total || b.length === 0) {
          throw new AppError(409, "export_restarted", "the data snapshot expired during the download; start it again");
        }
        yield b;
        off += b.length;
      }
    },
  };
}

function totalOf(cr: string | undefined): number | null {
  const m = cr ? /\/(\d+)\s*$/.exec(cr) : null;
  return m ? Number(m[1]) : null;
}

/** Deps.apps: resolves an org's app slug to its runtime service with the org's default key. */
export function appLookup(deps: Deps): AppLookup {
  return {
    async resolve(orgId, slug) {
      const org = await getOrg(await dbOf(deps), orgId);
      if (!org) return null;
      const cli = await orgClient(deps, org);
      const page = await rt(() => cli.listServices({ slug }));
      const s = page.items.find((x) => x.slug === slug);
      return s ? { serviceId: s.id, slug: s.slug, projectSlug: s.project } : null;
    },
  };
}
