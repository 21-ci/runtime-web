// Agent actions: write-tool calls that wait for approval (or run at once in auto mode). Every
// execution re-resolves the caller's access and is audited. Each action belongs to a run, whose events
// are the durable record of the proposal, the decision and the outcome (runs.ts).

import type { Deps } from "../app.ts";
import { audit } from "../audit/audit.ts";
import * as A from "../apps/service.ts";
import { dbOf, sealerOf } from "../auth/types.ts";
import type { SessionUser } from "../auth/types.ts";
import { newId } from "../crypto/random.ts";
import { AppError, conflict, notFound } from "../http/errors.ts";
import { orgAccess } from "../orgs/members.ts";
import { CONSOLE, append, brief, human, latestVersion, newWatch, safe, settle, startWatch, type Base, type EventInput } from "./runs.ts";
import type { Change, Tool } from "./tools.ts";
import { TOOL_BY_NAME, VERSIONED_TOOLS, plainDiff, resourceOf } from "./tools.ts";

export type ActionStatus = "done" | "rejected" | "failed";

export interface PendingView {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  summary: string;
}

/** What one execution returned. `denied` marks a refusal at execution time. */
export interface ActionOut {
  status: "done" | "failed";
  result?: unknown;
  error?: string;
  denied?: true;
}

export interface ActionMeta {
  actionId: string;
  conversationId: string;
  approval: "manual" | "auto";
  runId?: string | undefined;
}

export interface DiffView {
  action_id: string;
  tool: string;
  status: string;
  summary: string;
  /** Field by field. A secret's proposed value goes only to the user who decides. */
  changes: { path: string; before: unknown; after: unknown; secret?: boolean }[];
  /** The state at proposal and the same state now. Null when the tool has none. */
  base: Base | null;
  current: Base | null;
  stale: boolean;
}

type ActionRow = {
  id: string;
  org_id: string;
  conversation_id: string;
  user_id: string;
  tool: string;
  args: string;
  summary: string;
  status: string;
  run_id: string | null;
  base: string | null;
  [k: string]: unknown;
};

const MAX_RESULT = 64 * 1024;
const enc = new TextEncoder();
const dec = new TextDecoder();
const argsContext = (id: string) => `agent.action:${id}`;

/** The caller's access to the org, re-resolved from their current roles. */
export async function ctxFor(deps: Deps, user: SessionUser, orgSlug: string): Promise<A.OrgCtx> {
  const { org, subject, actor } = await orgAccess(deps, user, orgSlug, "org.update");
  return { deps, org, sub: subject, actor, cli: await A.orgClient(deps, org) };
}

/** A tool's outcome as JSON-safe data, capped so one answer cannot fill the context or the table. */
function capped(v: unknown): unknown {
  const text = JSON.stringify(v ?? null);
  return text.length <= MAX_RESULT ? JSON.parse(text) : { truncated: text.slice(0, MAX_RESULT) };
}

export const redacted = (t: Tool, args: Record<string, unknown>) => (t.redact ? t.redact(args) : args);

/**
 * The state a change is proposed against. One that cannot be read is not stored: execution still
 * re-checks permission, it just can no longer tell that the target changed.
 */
async function baseOf(c: A.OrgCtx, t: Tool, args: Record<string, unknown>): Promise<Base | null> {
  if (!t.base) return null;
  try {
    return await t.base(c, args);
  } catch {
    return null;
  }
}

/** Runs a write tool as c's user and audits it. Never throws: the outcome is data. */
export async function execute(c: A.OrgCtx, t: Tool, args: Record<string, unknown>, meta: ActionMeta): Promise<ActionOut> {
  // Read first: a version above this floor is the one the action creates.
  const versioned = VERSIONED_TOOLS.has(t.name);
  const target = resourceOf(t, args);
  const floor = versioned ? await latestVersion(c, target.id) : 0;
  let out: ActionOut;
  try {
    out = { status: "done", result: capped(await t.run(c, args)) };
  } catch (e) {
    const denied = e instanceof AppError && e.status === 403;
    out = { status: "failed", error: e instanceof AppError ? `${e.code}: ${e.message}` : "action failed", ...(denied ? { denied: true as const } : {}) };
    if (!(e instanceof AppError)) console.error("agent action failed:", e instanceof Error ? e.message : e);
  }
  await audit(c.deps, {
    actor: c.actor,
    orgId: c.org.id,
    action: "agent.action.execute",
    target: String(args.app ?? args.project ?? args.slug ?? ""),
    detail: { via: "agent", tool: t.name, action_id: meta.actionId, conversation_id: meta.conversationId, approval: meta.approval, status: out.status, args: redacted(t, args), ...(out.error ? { error: out.error } : {}), ...(out.denied ? { denied: true } : {}) },
  });
  if (meta.runId) await record(c, meta.runId, t, args, meta.actionId, out, floor, versioned);
  return out;
}

/** Writes the execution event and, for an action that made a version, starts following that version. */
async function record(c: A.OrgCtx, runId: string, t: Tool, args: Record<string, unknown>, actionId: string, out: ActionOut, floor: number, versioned: boolean): Promise<void> {
  const resource = resourceOf(t, args);
  let version: number | null = null;
  if (versioned && out.status === "done") {
    const latest = await latestVersion(c, resource.id);
    if (latest > floor) version = latest;
  }
  const what = t.summary(args);
  await append(await dbOf(c.deps), c.org.id, runId, c.deps.now(), {
    actor: CONSOLE,
    kind: "execution",
    status: out.status === "done" ? "ok" : out.denied ? "denied" : "failed",
    summary: out.status === "done" ? `${what}: done` : out.denied ? `${what}: not allowed` : `${what}: failed`,
    tool: t.name,
    actionId,
    resource,
    version: version ?? undefined,
    data: { error: out.error ?? null, result: out.status === "done" ? brief(out.result) : null },
  });
  // A linked deploy is queued and its version appears later, so the follow starts even without one.
  if (versioned && out.status === "done") await startWatch(c, runId, newWatch(resource.id, floor, c.deps.now()));
}

export async function createAction(
  c: A.OrgCtx,
  conversationId: string,
  t: Tool,
  args: Record<string, unknown>,
  status: "pending" | ActionStatus,
  runId: string,
): Promise<string> {
  const id = newId("agt_", c.deps.now());
  // A pending action keeps its full arguments sealed (env values are secrets); the shown copy is redacted.
  const sealed = status === "pending" ? await (await sealerOf(c.deps)).seal(enc.encode(JSON.stringify(args)), argsContext(id)) : null;
  // Read before the row exists, so a pending action always carries the state it was proposed against.
  const base = status === "pending" ? await baseOf(c, t, args) : null;
  await (await dbOf(c.deps)).run(
    `INSERT INTO agent_actions (id, org_id, conversation_id, user_id, tool, args, args_sealed, summary, status, created_at, run_id, base) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, c.org.id, conversationId, c.sub.userId, t.name, JSON.stringify(redacted(t, args)), sealed, t.summary(args), status, c.deps.now(), runId, base ? JSON.stringify(base) : null],
  );
  return id;
}

/** Stores the outcome of an action created as pending or run at once. */
export async function finish(c: A.OrgCtx, id: string, out: { status: ActionStatus; result?: unknown; error?: string }): Promise<void> {
  await (await dbOf(c.deps)).run("UPDATE agent_actions SET status = ?, result = ?, error = ?, decided_at = ?, args_sealed = NULL WHERE id = ?", [
    out.status,
    out.result === undefined ? null : JSON.stringify(out.result),
    out.error ?? null,
    c.deps.now(),
    id,
  ]);
}

export async function pendingOf(c: A.OrgCtx, conversationId: string): Promise<PendingView[]> {
  const rows = await (await dbOf(c.deps)).all<ActionRow>(
    "SELECT * FROM agent_actions WHERE org_id = ? AND conversation_id = ? AND status = 'pending' ORDER BY created_at, id",
    [c.org.id, conversationId],
  );
  return Promise.all(
    rows.map(async (r) => {
      const t = TOOL_BY_NAME.get(r.tool);
      let args = JSON.parse(r.args) as Record<string, unknown>;
      if (t?.pendingView) {
        try {
          args = await t.pendingView(c, await storedArgs(c, r.id));
        } catch {
          // The redacted copy stays when the live view cannot be built.
        }
      }
      return { id: r.id, tool: r.tool, args, summary: r.summary };
    }),
  );
}

/**
 * Approves or rejects a pending action. The claim is one conditional UPDATE, so two clicks run it once.
 * An approval runs only against the state it was proposed on: when that changed, the action fails as
 * `stale_base` and nothing runs.
 */
export async function decide(c: A.OrgCtx, id: string, approve: boolean): Promise<{ status: ActionStatus; result?: unknown; error?: string }> {
  const db = await dbOf(c.deps);
  const row = await db.first<ActionRow>("SELECT * FROM agent_actions WHERE id = ? AND org_id = ?", [id, c.org.id]);
  if (!row || row.user_id !== c.sub.userId) throw notFound();
  const claim = await db.run("UPDATE agent_actions SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'", [approve ? "running" : "rejected", c.deps.now(), id]);
  if (claim.changes === 0) throw conflict("action_decided", "this action was already decided");
  const t = TOOL_BY_NAME.get(row.tool);
  const runId = row.run_id;
  const emit = (ev: Omit<EventInput, "actor">): Promise<void> => (runId ? append(db, c.org.id, runId, c.deps.now(), { actor: human(c.sub.userId), ...ev }) : Promise.resolve());
  const close = async (): Promise<void> => {
    if (runId) await settle(db, runId, c.deps.now());
  };
  if (!approve || !t) {
    if (approve) {
      await finish(c, id, { status: "failed", error: "unknown tool" });
      await emit({ kind: "execution", status: "failed", summary: "This tool no longer exists.", tool: row.tool, actionId: id, data: { error: "unknown tool" } });
      await close();
      return { status: "failed", error: "unknown tool" };
    }
    await audit(c.deps, { actor: c.actor, orgId: c.org.id, action: "agent.action.reject", target: row.summary, detail: { via: "agent", tool: row.tool, action_id: id, conversation_id: row.conversation_id, status: "rejected" } });
    await note(c, row, "rejected by the user");
    await emit({ kind: "decision", status: "rejected", summary: "Rejected by the user", tool: row.tool, actionId: id });
    await close();
    return { status: "rejected" };
  }
  const args = await storedArgs(c, id);
  const resource = resourceOf(t, args);
  // The user approved what was proposed. If the target changed since, what would run now is not what they saw.
  const base = row.base ? (JSON.parse(row.base) as Base) : null;
  if (base) {
    let current: Base | null = null;
    try {
      current = t.base ? await t.base(c, args) : null;
    } catch {
      // A base that cannot be read counts as changed: the approval cannot be shown to match.
    }
    if (!current || current.digest !== base.digest) {
      await finish(c, id, { status: "failed", error: "stale_base" });
      await emit({
        kind: "execution",
        status: "failed",
        summary: `Not run: ${t.summary(args)}. The ${resource.type} changed since this was proposed.`,
        tool: t.name,
        actionId: id,
        resource,
        data: { error: "stale_base", base, current },
      });
      await note(c, row, "not run: the target changed since it was proposed. Ask again.");
      await close();
      throw conflict("stale_base", "this changed since the action was proposed; ask the agent again");
    }
  }
  await emit({ kind: "decision", status: "ok", summary: "Approved by the user", tool: t.name, actionId: id, resource });
  const out = await execute(c, t, args, { actionId: id, conversationId: row.conversation_id, approval: "manual", runId: row.run_id ?? undefined });
  await finish(c, id, out);
  await note(c, row, out.status === "done" ? `done: ${JSON.stringify(out.result ?? null).slice(0, 2000)}` : `failed: ${out.error}`);
  await close();
  return out;
}

/** A tool's own field view; for one without it, the fact that it creates or removes its target. */
async function changesOf(c: A.OrgCtx, t: Tool | undefined, tool: string, args: Record<string, unknown>): Promise<Change[]> {
  if (!t?.diff) return plainDiff(tool) ?? [];
  try {
    return await t.diff(c, args);
  } catch {
    return plainDiff(tool) ?? [];
  }
}

/** What an action changes, field by field, and whether its target moved since it was proposed. */
export async function diffOf(c: A.OrgCtx, id: string): Promise<DiffView> {
  const db = await dbOf(c.deps);
  const row = await db.first<ActionRow>("SELECT * FROM agent_actions WHERE id = ? AND org_id = ?", [id, c.org.id]);
  if (!row) throw notFound();
  const t = TOOL_BY_NAME.get(row.tool);
  const pending = row.status === "pending";
  // A decided action keeps only its redacted arguments.
  const args = pending ? await storedArgs(c, id) : (JSON.parse(row.args) as Record<string, unknown>);
  const base = row.base ? (JSON.parse(row.base) as Base) : null;
  let current: Base | null = null;
  if (pending && base && t?.base) {
    try {
      current = await t.base(c, args);
    } catch {
      // Left null: the change reads as stale, which is the safe answer.
    }
  }
  const changes = pending ? await changesOf(c, t, row.tool, args) : [];
  const own = row.user_id === c.sub.userId;
  return {
    action_id: id,
    tool: row.tool,
    status: row.status,
    summary: row.summary,
    changes: changes.map((ch) => ({ path: ch.path, before: safe(ch.before), after: ch.secret && !own ? "***" : safe(ch.after), ...(ch.secret ? { secret: true } : {}) })),
    base,
    current,
    stale: base !== null && (current === null || current.digest !== base.digest),
  };
}

async function storedArgs(c: A.OrgCtx, id: string): Promise<Record<string, unknown>> {
  const r = await (await dbOf(c.deps)).first<{ args_sealed: Uint8Array | null }>("SELECT args_sealed FROM agent_actions WHERE id = ?", [id]);
  if (!r?.args_sealed) return {};
  return JSON.parse(dec.decode(await (await sealerOf(c.deps)).open(r.args_sealed, argsContext(id)))) as Record<string, unknown>;
}

/** Lets the next chat turn see how the user decided. */
async function note(c: A.OrgCtx, row: ActionRow, text: string): Promise<void> {
  const db = await dbOf(c.deps);
  const conv = await db.first<{ messages: string }>("SELECT messages FROM agent_conversations WHERE id = ? AND org_id = ?", [row.conversation_id, c.org.id]);
  if (!conv) return;
  const msgs = JSON.parse(conv.messages) as unknown[];
  msgs.push({ role: "user", content: `[Action ${row.id} (${row.summary}) ${text}]` });
  await db.run("UPDATE agent_conversations SET messages = ?, updated_at = ? WHERE id = ?", [JSON.stringify(msgs), c.deps.now(), row.conversation_id]);
}
