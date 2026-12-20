// Runs: one chat turn and the ordered, durable record of what it did. That record is the supervision
// timeline: the intent, what the agent proposed, how the user decided, what ran, and what the console then
// observed of the build, the activation and the App's health.
//
// An event is a bounded, redacted fact. Never stored here: env values, sealed arguments, tool results, the
// model's system prompt or upstream error text.

import type { Deps } from "../app.ts";
import * as A from "../apps/service.ts";
import { audit } from "../audit/audit.ts";
import { dbOf } from "../auth/types.ts";
import { newId } from "../crypto/random.ts";
import { invalid, notFound } from "../http/errors.ts";
import { csvLine, exportFileName, exportFormat, exportResponse, isoTime } from "../http/export.ts";
import { json } from "../http/json.ts";
import { rt } from "../runtime/errors.ts";
import type { Db, SqlArg } from "../storage/types.ts";

export type RunStatus = "running" | "waiting" | "finished";
export type RunOutcome = "answered" | "applied" | "partial" | "rejected" | "failed" | "denied" | "interrupted";
export type EventKind = "intent" | "message" | "tool" | "proposed" | "decision" | "execution" | "build" | "activation" | "health" | "error";
export type EventStatus = "ok" | "pending" | "failed" | "rejected" | "denied" | "interrupted" | "unknown" | "errors";
export type ActorType = "human" | "agent" | "system";

/** The state a change was proposed against: what it covers, and a digest of it. */
export interface Base {
  key: string;
  digest: string;
}

export interface Resource {
  type: string;
  id: string;
}

type RunRow = {
  id: string;
  org_id: string;
  conversation_id: string;
  user_id: string;
  message: string;
  model: string;
  status: string;
  outcome: string | null;
  error: string | null;
  chat_done: number;
  deploy: string | null;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
};

type EventRow = {
  run_id: string;
  seq: number;
  ts: number;
  actor_type: string;
  actor_id: string;
  kind: string;
  status: string;
  tool: string | null;
  action_id: string | null;
  resource_type: string | null;
  resource_id: string | null;
  version: number | null;
  summary: string;
  data: string;
};

/** What the console still follows for an action that created or deployed a version. */
export interface DeployWatch {
  app: string;
  started_at: number;
  /** Versions above this number did not exist before the action ran. */
  floor: number;
  /** Set once the action's version is known. */
  version: number | null;
  build: "building" | "ready" | "failed" | null;
  live: boolean;
  activated_at: number | null;
  health: { requests: number; errors: number } | null;
  done: boolean;
}

export interface RunView {
  id: string;
  conversation_id: string;
  user: { id: string; name: string };
  /** The intent text. Only the run's own user reads it. */
  message: string;
  /** The first thing the run did, safe for every admin. */
  subject: string;
  model: string;
  status: RunStatus;
  outcome: RunOutcome | null;
  error: string | null;
  counts: { pending: number; applied: number; failed: number; rejected: number };
  deploy: { app: string; version: number | null; build: "building" | "ready" | "failed" | null; live: boolean; health: { requests: number; errors: number } | null; done: boolean } | null;
  last_event_seq: number;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
}

export interface EventView {
  id: string;
  run_id: string;
  seq: number;
  ts: number;
  actor: { type: ActorType; id: string; name?: string };
  kind: EventKind;
  status: EventStatus;
  tool: string | null;
  action_id: string | null;
  resource: Resource | null;
  version: number | null;
  summary: string;
  data: unknown;
}

const MAX_SUMMARY = 300;
const MAX_TEXT = 2000;
const MAX_DATA = 6 * 1024;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
/** Past this, something still marked running was left open by a crash: a real turn or tool call ends sooner. */
const RUNNING_STALE_MS = 10 * 60_000;
/** How long the console keeps following a version that has not appeared, finished building or gone live. */
const WATCH_MAX_MS = 30 * 60_000;
/** Health is read this long after activation, so the first requests have had time to arrive. */
const HEALTH_WAIT_MS = 60_000;
/** Runs whose deployment one page read follows; each costs runtime calls. */
const WATCH_PAGE_MAX = 3;

/** The three kinds of actor on a timeline: the user who asked, the model that answered, the console that observed. */
export const AGENT = { type: "agent", id: "agent" } as const;
export const CONSOLE = { type: "system", id: "console" } as const;
export const human = (id: string) => ({ type: "human", id }) as const;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

export const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

/** JSON-safe and bounded: long strings are clipped, long lists and maps are cut, deep values collapse. */
export function safe(v: unknown, depth = 0, text = 400): unknown {
  if (depth > 4) return "…";
  if (typeof v === "string") return clip(v, text);
  if (v === null || v === undefined) return null;
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (Array.isArray(v)) return v.slice(0, 50).map((x) => safe(x, depth + 1, text));
  if (typeof v === "object") {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .slice(0, 50)
        .map(([k, x]) => [clip(k, 200), safe(x, depth + 1, text)]),
    );
  }
  return null;
}

/** The scalars of a tool result that say what happened: a slug, a version, a state. Nothing larger. */
export function brief(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const shown = ["slug", "name", "project", "environment", "version", "live_version", "build_state", "state", "delivery", "host", "id", "code"];
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>)
      .filter(([k, x]) => shown.includes(k) && (x === null || ["string", "number", "boolean"].includes(typeof x)))
      .map(([k, x]) => [k, typeof x === "string" ? clip(x, 120) : x]),
  );
}

function pack(v: unknown, text: number): string {
  const bounded = JSON.stringify(safe(v, 0, text));
  return bounded.length <= MAX_DATA ? bounded : JSON.stringify({ truncated: bounded.slice(0, MAX_DATA) });
}

export interface EventInput {
  actor: { type: ActorType; id: string };
  kind: EventKind;
  status: EventStatus;
  summary: string;
  tool?: string | undefined;
  actionId?: string | undefined;
  resource?: Resource | undefined;
  version?: number | undefined;
  data?: unknown;
  /** Longest string kept in `data`. The default suits arguments and results; prose may keep more. */
  text?: number | undefined;
}

/** Appends one event. The row takes its own sequence number, so two writers cannot share one. */
export async function append(db: Db, orgId: string, runId: string, now: number, ev: EventInput): Promise<void> {
  await db.run(
    `INSERT INTO agent_events (org_id, run_id, seq, ts, actor_type, actor_id, kind, status, tool, action_id, resource_type, resource_id, version, summary, data)
     VALUES (?, ?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM agent_events WHERE run_id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      orgId,
      runId,
      runId,
      now,
      ev.actor.type,
      ev.actor.id,
      ev.kind,
      ev.status,
      ev.tool ?? null,
      ev.actionId ?? null,
      ev.resource?.type ?? null,
      ev.resource?.id ?? null,
      ev.version ?? null,
      clip(ev.summary, MAX_SUMMARY),
      pack(ev.data, ev.text ?? 400),
    ],
  );
  await db.run("UPDATE agent_runs SET updated_at = ? WHERE id = ?", [now, runId]);
}

// ---- lifecycle ----

/** Opens the run for one chat turn. The first event is the user's intent. */
export async function startRun(c: A.OrgCtx, conversationId: string, message: string, model: string): Promise<string> {
  const db = await dbOf(c.deps);
  const now = c.deps.now();
  const id = newId("agr_", now);
  await db.run(
    "INSERT INTO agent_runs (id, org_id, conversation_id, user_id, message, model, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)",
    [id, c.org.id, conversationId, c.sub.userId, clip(message, MAX_TEXT), clip(model, 120), now, now],
  );
  await append(db, c.org.id, id, now, {
    actor: human(c.sub.userId),
    kind: "intent",
    status: "ok",
    summary: clip(message, MAX_SUMMARY),
    data: { message: clip(message, MAX_TEXT) },
    text: MAX_TEXT,
  });
  return id;
}

/** Records why a turn stopped. Only a stable code is kept: upstream text may quote a secret. */
export async function failRun(deps: Deps, orgId: string, runId: string, code: string, now: number): Promise<void> {
  const db = await dbOf(deps);
  await append(db, orgId, runId, now, { actor: CONSOLE, kind: "error", status: "failed", summary: `The turn stopped: ${code}`, data: { code } });
  await db.run("UPDATE agent_runs SET error = ? WHERE id = ?", [code, runId]);
}

/** Closes the chat part of a run. Actions it proposed can still be waiting. */
export async function completeRun(deps: Deps, runId: string, now: number): Promise<void> {
  const db = await dbOf(deps);
  await db.run("UPDATE agent_runs SET chat_done = 1 WHERE id = ?", [runId]);
  await settle(db, runId, now);
}

/** `refused` holds the actions whose execution ended denied or interrupted, by action id. */
function outcomeOf(acts: { id: string; status: string }[], refused: Map<string, string>, error: string | null): RunOutcome {
  if (acts.length === 0) return error ? "failed" : "answered";
  const count = (s: string) => acts.filter((a) => a.status === s).length;
  // Interrupted outranks the rest: something may or may not have run, and the user has to look.
  if (count("running") > 0 || [...refused.values()].includes("interrupted")) return "interrupted";
  if (count("failed") === acts.length) return acts.every((a) => refused.get(a.id) === "denied") ? "denied" : "failed";
  if (count("done") === acts.length) return "applied";
  if (count("rejected") === acts.length) return "rejected";
  return "partial";
}

/** Recomputes a run's status and outcome from its actions. Called whenever one reaches a terminal state. */
export async function settle(db: Db, runId: string, now: number): Promise<void> {
  const run = await db.first<RunRow>("SELECT * FROM agent_runs WHERE id = ?", [runId]);
  if (!run) return;
  const acts = await db.all<{ id: string; status: string }>("SELECT id, status FROM agent_actions WHERE run_id = ?", [runId]);
  const refusedRows = await db.all<{ action_id: string; status: string }>(
    "SELECT DISTINCT action_id, status FROM agent_events WHERE run_id = ? AND kind = 'execution' AND status IN ('denied', 'interrupted')",
    [runId],
  );
  const refused = new Map(refusedRows.map((r) => [r.action_id, r.status]));
  let status: RunStatus = "running";
  let outcome: RunOutcome | null = run.outcome as RunOutcome | null;
  if (acts.some((a) => a.status === "pending")) status = "waiting";
  else if (run.chat_done) {
    status = "finished";
    outcome = outcomeOf(acts, refused, run.error);
  }
  await db.run("UPDATE agent_runs SET status = ?, outcome = ?, finished_at = ?, updated_at = ? WHERE id = ?", [
    status,
    outcome,
    status === "finished" ? (run.finished_at ?? now) : run.finished_at,
    now,
    runId,
  ]);
}

/** Closes what a crash left open: an action or a turn still marked running long after any real one ends. */
export async function sweepInterrupted(deps: Deps, now: number): Promise<void> {
  const db = await dbOf(deps);
  const stale = now - RUNNING_STALE_MS;
  // Both lists are read before anything is written: an append moves the run's updated_at.
  const acts = await db.all<{ id: string; org_id: string; run_id: string | null; tool: string; summary: string }>(
    "SELECT id, org_id, run_id, tool, summary FROM agent_actions WHERE status = 'running' AND decided_at < ?",
    [stale],
  );
  const runs = await db.all<{ id: string; org_id: string }>("SELECT id, org_id FROM agent_runs WHERE chat_done = 0 AND updated_at < ?", [stale]);
  const touched = new Set<string>();
  for (const a of acts) {
    await db.run("UPDATE agent_actions SET status = 'failed', error = 'interrupted', args_sealed = NULL WHERE id = ?", [a.id]);
    if (!a.run_id) continue;
    await append(db, a.org_id, a.run_id, now, {
      actor: CONSOLE,
      kind: "execution",
      status: "interrupted",
      summary: "The console stopped while this ran. Check the App before asking again.",
      tool: a.tool,
      actionId: a.id,
      data: { error: "interrupted" },
    });
    touched.add(a.run_id);
  }
  for (const r of runs) {
    await append(db, r.org_id, r.id, now, {
      actor: CONSOLE,
      kind: "error",
      status: "interrupted",
      summary: "The turn did not finish. Nothing it had not already proposed was run.",
      data: { code: "interrupted" },
    });
    await db.run("UPDATE agent_runs SET error = 'interrupted', chat_done = 1 WHERE id = ?", [r.id]);
    touched.add(r.id);
  }
  for (const id of touched) await settle(db, id, now);
}

// ---- following an action's version ----

export function newWatch(app: string, floor: number, now: number): DeployWatch {
  return { app, started_at: now, floor, version: null, build: null, live: false, activated_at: null, health: null, done: false };
}

function parseWatch(s: string | null): DeployWatch | null {
  if (!s) return null;
  try {
    const w = JSON.parse(s) as Partial<DeployWatch>;
    if (typeof w !== "object" || w === null || typeof w.app !== "string") return null;
    return {
      app: w.app,
      started_at: typeof w.started_at === "number" ? w.started_at : 0,
      floor: typeof w.floor === "number" ? w.floor : 0,
      version: typeof w.version === "number" ? w.version : null,
      build: w.build === "building" || w.build === "ready" || w.build === "failed" ? w.build : null,
      live: w.live === true,
      activated_at: typeof w.activated_at === "number" ? w.activated_at : null,
      health: w.health && typeof w.health === "object" ? w.health : null,
      done: w.done === true,
    };
  } catch {
    return null;
  }
}

const needsFollow = (r: Pick<RunRow, "deploy">): boolean => {
  const w = parseWatch(r.deploy);
  return w !== null && !w.done;
};

/** Another writer advanced this watch first. Its events are the record; this writer stops. */
class Superseded extends Error {}

/** Requests and errors the node counted in its shortest window. Null when they cannot be read. */
async function healthOf(c: A.OrgCtx, slug: string): Promise<DeployWatch["health"]> {
  try {
    const app = await A.appFor(c, slug, "app.logs.read");
    const raw = await rt(() => c.cli.stats(app.id, "5m"));
    const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    return { requests: num(o.count), errors: num(o.errors) };
  } catch {
    return null;
  }
}

const healthStatus = (h: DeployWatch["health"]): EventStatus => (h === null ? "unknown" : h.errors > 0 ? "errors" : h.requests === 0 ? "unknown" : "ok");
const healthText = (h: DeployWatch["health"]): string =>
  h === null ? "Health could not be read" : h.requests === 0 ? "No requests in the last 5 minutes" : `${h.requests} requests in the last 5 minutes, ${h.errors} errors`;

/**
 * Records one step of what is now true of the action's version: that it exists, is building, built or
 * failed, is live, or its health. The step replaces the stored watch only if no other writer replaced it
 * first, so two readers polling at once cannot record the same step twice.
 *
 * Returns the stored watch after the step, or null when there was nothing to record.
 */
async function follow(c: A.OrgCtx, runId: string, raw: string): Promise<string | null> {
  const w = parseWatch(raw);
  if (!w || w.done) return null;
  const db = await dbOf(c.deps);
  let stored = raw;
  const step = async (patch: Partial<DeployWatch>): Promise<string> => {
    const next = JSON.stringify({ ...w, ...patch });
    const out = await db.run("UPDATE agent_runs SET deploy = ? WHERE id = ? AND deploy = ?", [next, runId, stored]);
    if (out.changes === 0) throw new Superseded();
    stored = next;
    Object.assign(w, patch);
    return next;
  };
  const emit = (kind: "build" | "activation" | "health", status: EventStatus, summary: string, data?: unknown): Promise<void> =>
    append(db, c.org.id, runId, c.deps.now(), { actor: CONSOLE, kind, status, summary, resource: { type: "app", id: w.app }, version: w.version ?? undefined, data });
  try {
    let versions: Awaited<ReturnType<typeof A.listVersions>>;
    try {
      versions = await A.listVersions(c, w.app);
    } catch {
      // The App is gone or no longer readable: there is nothing left to observe.
      return await step({ done: true });
    }
    const v = w.version !== null ? versions.find((x) => x.version === w.version) : versions.find((x) => x.version > w.floor);
    if (!v) return c.deps.now() - w.started_at >= WATCH_MAX_MS ? step({ done: true }) : null;
    if (w.version === null) return await step({ version: v.version });
    const building = v.build_state === "pending" || v.build_state === "building" || v.build_state === "fetching";
    if (building) {
      if (w.build !== null) return null;
      const next = await step({ build: "building" });
      await emit("build", "pending", `Version ${v.version} is building`);
      return next;
    }
    if (w.build !== "ready" && w.build !== "failed") {
      const build = v.build_state === "ready" ? "ready" : "failed";
      const next = await step({ build });
      await emit(
        "build",
        build === "ready" ? "ok" : "failed",
        build === "ready" ? `Version ${v.version} built` : `Version ${v.version} failed to build`,
        build === "ready" ? undefined : { code: v.failure?.code ?? null, reason: v.failure?.reason ?? null },
      );
      return build === "failed" ? step({ done: true }) : next;
    }
    if (v.live && w.activated_at === null) {
      const next = await step({ live: true, activated_at: c.deps.now() });
      await emit("activation", "ok", `Version ${v.version} is live`);
      return next;
    }
    if (w.activated_at !== null && c.deps.now() - w.activated_at >= HEALTH_WAIT_MS) {
      const health = await healthOf(c, w.app);
      const next = await step({ health, done: true });
      await emit("health", healthStatus(health), healthText(health), health);
      return next;
    }
    return null;
  } catch (e) {
    if (!(e instanceof Superseded)) throw e;
    return null;
  }
}

/** Records every step of the version that is already true. Health waits for its delay after activation. */
async function followAll(c: A.OrgCtx, runId: string, raw: string): Promise<void> {
  let stored: string | null = raw;
  // A pass records at most one of: found, building, built, live, healthy.
  for (let i = 0; i < 6 && stored !== null; i++) stored = await follow(c, runId, stored);
}

/** Starts following an action's version and records what is already true of it. */
export async function startWatch(c: A.OrgCtx, runId: string, w: DeployWatch): Promise<void> {
  const db = await dbOf(c.deps);
  const raw = JSON.stringify(w);
  await db.run("UPDATE agent_runs SET deploy = ? WHERE id = ?", [raw, runId]);
  await followAll(c, runId, raw);
}

/** The newest version number of an App, or 0 when it has none or cannot be read. */
export async function latestVersion(c: A.OrgCtx, slug: string): Promise<number> {
  if (!slug) return 0;
  try {
    return (await A.listVersions(c, slug))[0]?.version ?? 0;
  } catch {
    return 0;
  }
}

// ---- reads ----

function pageParams(q: URLSearchParams): { limit: number; cursor: string | null; after: number } {
  let limit = DEFAULT_LIMIT;
  const raw = q.get("limit");
  if (raw !== null && raw !== "") {
    limit = Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) throw invalid({ limit: "out_of_range" });
  }
  const cursor = q.get("cursor");
  if (cursor !== null && cursor.length > 120) throw invalid({ cursor: "invalid" });
  let after = 0;
  const rawAfter = q.get("after");
  if (rawAfter !== null && rawAfter !== "") {
    after = Number(rawAfter);
    if (!Number.isInteger(after) || after < 0) throw invalid({ after: "out_of_range" });
  }
  return { limit, cursor, after };
}

/** The cursor is the last row's own position, so rows added since cannot shift the next page. */
const encodeCursor = (t: number, id: string): string => `${t}:${id}`;

function decodeCursor(s: string | null): { t: number; id: string } | null {
  if (!s) return null;
  const m = /^(\d{1,15}):([A-Za-z0-9_]{1,64})$/.exec(s);
  if (!m) throw invalid({ cursor: "invalid" });
  return { t: Number(m[1]), id: m[2] ?? "" };
}

async function ownedRun(db: Db, orgId: string, id: string): Promise<RunRow> {
  const run = await db.first<RunRow>("SELECT * FROM agent_runs WHERE id = ? AND org_id = ?", [id, orgId]);
  if (!run) throw notFound();
  return run;
}

async function names(db: Db, ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (unique.length === 0) return new Map();
  const rows = await db.all<{ id: string; name: string }>(`SELECT id, name FROM users WHERE id IN (${unique.map(() => "?").join(",")})`, unique);
  return new Map(rows.map((r) => [r.id, r.name]));
}

function eventView(e: EventRow, people: Map<string, string>, full: boolean): EventView {
  // Another admin sees what the run did, not what was said in it.
  const privateText = !full && (e.kind === "intent" || e.kind === "message");
  return {
    id: `${e.run_id}:${e.seq}`,
    run_id: e.run_id,
    seq: Number(e.seq),
    ts: e.ts,
    actor: { type: e.actor_type as ActorType, id: e.actor_id, ...(e.actor_type === "human" ? { name: people.get(e.actor_id) ?? "" } : {}) },
    kind: e.kind as EventKind,
    status: e.status as EventStatus,
    tool: e.tool,
    action_id: e.action_id,
    resource: e.resource_type && e.resource_id ? { type: e.resource_type, id: e.resource_id } : null,
    version: e.version,
    summary: privateText ? "" : e.summary,
    data: privateText ? {} : (JSON.parse(e.data) as unknown),
  };
}

async function views(db: Db, rows: RunRow[], viewer: string): Promise<RunView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const marks = ids.map(() => "?").join(",");
  const counts = await db.all<{ run_id: string; status: string; n: number }>(
    `SELECT run_id, status, COUNT(*) AS n FROM agent_actions WHERE run_id IN (${marks}) GROUP BY run_id, status`,
    ids,
  );
  const seqs = await db.all<{ run_id: string; seq: number | null }>(
    `SELECT run_id, MAX(seq) AS seq FROM agent_events WHERE run_id IN (${marks}) GROUP BY run_id`,
    ids,
  );
  const firsts = await db.all<{ run_id: string; summary: string }>(
    `SELECT e.run_id, e.summary FROM agent_events e WHERE e.run_id IN (${marks}) AND e.kind IN ('proposed', 'tool')
       AND e.seq = (SELECT MIN(x.seq) FROM agent_events x WHERE x.run_id = e.run_id AND x.kind IN ('proposed', 'tool'))`,
    ids,
  );
  const people = await names(db, rows.map((r) => r.user_id));
  return rows.map((r) => {
    const w = parseWatch(r.deploy);
    const countOf = (s: string) => Number(counts.find((x) => x.run_id === r.id && x.status === s)?.n ?? 0);
    return {
      id: r.id,
      conversation_id: r.conversation_id,
      user: { id: r.user_id, name: people.get(r.user_id) ?? "" },
      message: r.user_id === viewer ? r.message : "",
      subject: firsts.find((x) => x.run_id === r.id)?.summary ?? "",
      model: r.model,
      status: r.status as RunStatus,
      outcome: (r.outcome ?? null) as RunOutcome | null,
      error: r.error,
      counts: { pending: countOf("pending"), applied: countOf("done"), failed: countOf("failed"), rejected: countOf("rejected") },
      deploy: w ? { app: w.app, version: w.version, build: w.build, live: w.live, health: w.health, done: w.done } : null,
      last_event_seq: Number(seqs.find((x) => x.run_id === r.id)?.seq ?? 0),
      created_at: r.created_at,
      updated_at: r.updated_at,
      finished_at: r.finished_at,
    };
  });
}

/** Newest first. A page ends where the next begins, whatever is added in between. */
export async function listRuns(c: A.OrgCtx, q: URLSearchParams): Promise<{ items: RunView[]; next_cursor: string | null }> {
  const db = await dbOf(c.deps);
  const now = c.deps.now();
  await sweepInterrupted(c.deps, now);
  const { limit, cursor } = pageParams(q);
  const status = q.get("status");
  if (status !== null && !["active", "running", "waiting", "finished"].includes(status)) throw invalid({ status: "not_one_of" });
  const after = decodeCursor(cursor);
  const where = ["r.org_id = ?"];
  const args: SqlArg[] = [c.org.id];
  // "active" is a run that still needs time or a decision: running, or waiting for an approval.
  if (status === "active") where.push("r.status IN ('running', 'waiting')");
  else if (status) {
    where.push("r.status = ?");
    args.push(status);
  }
  if (after) {
    where.push("(r.created_at < ? OR (r.created_at = ? AND r.id < ?))");
    args.push(after.t, after.t, after.id);
  }
  const rows = await db.all<RunRow>(`SELECT r.* FROM agent_runs r WHERE ${where.join(" AND ")} ORDER BY r.created_at DESC, r.id DESC LIMIT ?`, [...args, limit + 1]);
  const page = rows.slice(0, limit);
  // A page follows only a few unfinished deployments; the run's own reads follow the rest.
  for (const r of page.filter(needsFollow).slice(0, WATCH_PAGE_MAX)) await followAll(c, r.id, r.deploy ?? "");
  const fresh = page.length ? await db.all<RunRow>(`SELECT * FROM agent_runs WHERE id IN (${page.map(() => "?").join(",")})`, page.map((r) => r.id)) : [];
  const items = await views(db, page.map((r) => fresh.find((x) => x.id === r.id) ?? r), c.sub.userId);
  const last = page.at(-1);
  return { items, next_cursor: rows.length > limit && last ? encodeCursor(last.created_at, last.id) : null };
}

export async function getRun(c: A.OrgCtx, id: string): Promise<RunView> {
  const db = await dbOf(c.deps);
  await sweepInterrupted(c.deps, c.deps.now());
  const run = await ownedRun(db, c.org.id, id);
  if (needsFollow(run)) await followAll(c, run.id, run.deploy ?? "");
  const view = (await views(db, [await ownedRun(db, c.org.id, id)], c.sub.userId))[0];
  if (!view) throw notFound();
  return view;
}

const EXPORT_COLUMNS = ["seq", "ts", "kind", "status", "actor_type", "actor_id", "actor_name", "tool", "action_id", "resource", "version", "summary", "data"] as const;

/** One run's events: a page from `after` for the timeline, or the whole run as a file. An event is never returned twice to the same reader. */
export async function eventsResponse(c: A.OrgCtx, id: string, q: URLSearchParams): Promise<Response> {
  const db = await dbOf(c.deps);
  await sweepInterrupted(c.deps, c.deps.now());
  let run = await ownedRun(db, c.org.id, id);
  if (needsFollow(run)) {
    await followAll(c, run.id, run.deploy ?? "");
    run = await ownedRun(db, c.org.id, id);
  }
  const full = run.user_id === c.sub.userId;
  const format = exportFormat(q, ["csv", "ndjson"] as const);
  if (format) {
    const rows = await db.all<EventRow>("SELECT * FROM agent_events WHERE run_id = ? ORDER BY seq", [id]);
    const people = await names(db, rows.filter((e) => e.actor_type === "human").map((e) => e.actor_id));
    const flat = rows.map((e) => {
      const v = eventView(e, people, full);
      return {
        seq: v.seq,
        ts: isoTime(v.ts),
        kind: v.kind,
        status: v.status,
        actor_type: v.actor.type,
        actor_id: v.actor.id,
        actor_name: v.actor.name ?? "",
        tool: v.tool,
        action_id: v.action_id,
        resource: v.resource ? `${v.resource.type}:${v.resource.id}` : "",
        version: v.version,
        summary: v.summary,
        data: JSON.stringify(v.data),
      };
    });
    await audit(c.deps, { actor: c.actor, orgId: c.org.id, action: "agent.events.export", target: id, detail: { format, rows: flat.length } });
    return exportResponse({
      fileName: exportFileName([c.org.slug, "agent-run", id], "events", rows[0]?.ts ?? null, c.deps.now(), format),
      format,
      rows: flat,
      ...(format === "csv" ? { header: csvLine([...EXPORT_COLUMNS]) } : {}),
      line: (row) => (format === "csv" ? csvLine(EXPORT_COLUMNS.map((k) => row[k])) : JSON.stringify(row)),
    });
  }
  const { limit, after } = pageParams(q);
  const rows = await db.all<EventRow>("SELECT * FROM agent_events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?", [id, after, limit + 1]);
  const page = rows.slice(0, limit);
  const people = await names(db, page.filter((e) => e.actor_type === "human").map((e) => e.actor_id));
  const last = page.at(-1);
  return json({ items: page.map((e) => eventView(e, people, full)), next_after: rows.length > limit && last ? Number(last.seq) : null });
}
