// Agent actions: write-tool calls that wait for approval (or run at once in auto mode). Every
// execution re-resolves the caller's access and is audited.

import type { Deps } from "../app.ts";
import { audit } from "../audit/audit.ts";
import * as A from "../apps/service.ts";
import { dbOf, sealerOf } from "../auth/types.ts";
import type { SessionUser } from "../auth/types.ts";
import { newId } from "../crypto/random.ts";
import { AppError, conflict, notFound } from "../http/errors.ts";
import { orgAccess } from "../orgs/members.ts";
import type { Tool } from "./tools.ts";
import { TOOL_BY_NAME } from "./tools.ts";

export type ActionStatus = "done" | "rejected" | "failed";

export interface PendingView {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  summary: string;
}

interface ActionRow {
  id: string;
  org_id: string;
  conversation_id: string;
  user_id: string;
  tool: string;
  args: string;
  summary: string;
  status: string;
  [k: string]: unknown;
}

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

/** Runs a write tool as c's user and audits it. Never throws: the outcome is data. */
export async function execute(
  c: A.OrgCtx,
  t: Tool,
  args: Record<string, unknown>,
  meta: { actionId: string; conversationId: string; approval: "manual" | "auto" },
): Promise<{ status: "done" | "failed"; result?: unknown; error?: string }> {
  let out: { status: "done" | "failed"; result?: unknown; error?: string };
  try {
    out = { status: "done", result: capped(await t.run(c, args)) };
  } catch (e) {
    out = { status: "failed", error: e instanceof AppError ? `${e.code}: ${e.message}` : "action failed" };
    if (!(e instanceof AppError)) console.error("agent action failed:", e instanceof Error ? e.message : e);
  }
  await audit(c.deps, {
    actor: c.actor,
    orgId: c.org.id,
    action: "agent.action.execute",
    target: String(args.app ?? args.project ?? args.slug ?? ""),
    detail: { via: "agent", tool: t.name, action_id: meta.actionId, conversation_id: meta.conversationId, approval: meta.approval, status: out.status, args: redacted(t, args), ...(out.error ? { error: out.error } : {}) },
  });
  return out;
}

export async function createAction(
  c: A.OrgCtx,
  conversationId: string,
  t: Tool,
  args: Record<string, unknown>,
  status: "pending" | ActionStatus,
): Promise<string> {
  const id = newId("agt_", c.deps.now());
  // A pending action keeps its full arguments sealed (env values are secrets); the shown copy is redacted.
  const sealed = status === "pending" ? await (await sealerOf(c.deps)).seal(enc.encode(JSON.stringify(args)), argsContext(id)) : null;
  await (await dbOf(c.deps)).run(
    `INSERT INTO agent_actions (id, org_id, conversation_id, user_id, tool, args, args_sealed, summary, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, c.org.id, conversationId, c.sub.userId, t.name, JSON.stringify(redacted(t, args)), sealed, t.summary(args), status, c.deps.now()],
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

/** Approves or rejects a pending action. The claim is one conditional UPDATE, so two clicks run it once. */
export async function decide(c: A.OrgCtx, id: string, approve: boolean): Promise<{ status: ActionStatus; result?: unknown; error?: string }> {
  const db = await dbOf(c.deps);
  const row = await db.first<ActionRow>("SELECT * FROM agent_actions WHERE id = ? AND org_id = ?", [id, c.org.id]);
  if (!row || row.user_id !== c.sub.userId) throw notFound();
  const claim = await db.run("UPDATE agent_actions SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'", [approve ? "running" : "rejected", c.deps.now(), id]);
  if (claim.changes === 0) throw conflict("action_decided", "this action was already decided");
  const t = TOOL_BY_NAME.get(row.tool);
  if (!approve || !t) {
    if (approve) {
      await finish(c, id, { status: "failed", error: "unknown tool" });
      return { status: "failed", error: "unknown tool" };
    }
    await audit(c.deps, { actor: c.actor, orgId: c.org.id, action: "agent.action.reject", target: row.summary, detail: { via: "agent", tool: row.tool, action_id: id, conversation_id: row.conversation_id, status: "rejected" } });
    await note(c, row, "rejected by the user");
    return { status: "rejected" };
  }
  const args = await storedArgs(c, id);
  const out = await execute(c, t, args, { actionId: id, conversationId: row.conversation_id, approval: "manual" });
  await finish(c, id, out);
  await note(c, row, out.status === "done" ? `done: ${JSON.stringify(out.result ?? null).slice(0, 2000)}` : `failed: ${out.error}`);
  return out;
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
