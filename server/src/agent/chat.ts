// One chat turn: the conversation goes to an OpenAI-compatible /chat/completions endpoint with function
// calling. Read tools run at once; write tools become pending actions unless the org approves automatically.

import type { Deps } from "../app.ts";
import * as A from "../apps/service.ts";
import { dbOf } from "../auth/types.ts";
import { newId } from "../crypto/random.ts";
import { AppError, conflict, invalid, notFound } from "../http/errors.ts";
import { readCapped } from "../git/provider.ts";
import { createAction, execute, finish, pendingOf, redacted, type PendingView } from "./actions.ts";
import { assertEndpoint, openConfig } from "./config.ts";
import { TOOLS, TOOL_BY_NAME, resourceOf } from "./tools.ts";
import { AGENT, CONSOLE, append, completeRun, failRun, startRun, type EventInput } from "./runs.ts";

export interface ChatMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  tool?: string;
}

export interface ChatResult {
  conversation_id: string;
  /** The run this turn opened: the durable timeline of what the turn did. */
  run_id: string;
  messages: ChatMessage[];
  pending: PendingView[];
}

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

type Wire =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

const MAX_MESSAGE = 8000;
const MAX_HISTORY = 80;
const MAX_STEPS = 6;
const MODEL_TIMEOUT_MS = 60_000;
const MAX_ANSWER_BYTES = 1 << 20;
const MAX_TOOL_TEXT = 12_000;

const SYSTEM = `You are the assistant of a hosting console. You manage Projects, Apps, environment variables, domains, Git links and deploys through tools. Use read tools freely. Changes may need the user's approval: when a tool answers "pending_approval", tell the user it awaits their approval and do not repeat the call. Never invent slugs; look them up first. Answer briefly.`;

interface Ctx {
  c: A.OrgCtx;
  convId: string;
  auto: boolean;
  runId: string;
}

/** Adds one event to the turn's run. Most are the agent's; a decision made by the org's approval mode is the console's. */
async function event(x: Ctx, ev: Omit<EventInput, "actor">, actor: EventInput["actor"] = AGENT): Promise<void> {
  await append(await dbOf(x.c.deps), x.c.org.id, x.runId, x.c.deps.now(), { actor, ...ev });
}

async function callModel(deps: Deps, cfg: { base_url: string; model: string; api_key: string | null }, messages: Wire[]): Promise<{ content: string | null; tool_calls: ToolCall[] }> {
  const url = `${cfg.base_url.replace(/\/+$/, "")}/chat/completions`;
  let res: Response;
  try {
    res = await (deps.fetch ?? globalThis.fetch)(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      headers: { "content-type": "application/json", ...(cfg.api_key ? { authorization: `Bearer ${cfg.api_key}` } : {}) },
      body: JSON.stringify({
        model: cfg.model,
        messages: [{ role: "system", content: SYSTEM }, ...messages],
        tools: TOOLS.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } })),
        tool_choice: "auto",
      }),
    });
  } catch {
    throw new AppError(502, "agent_unreachable", "the model endpoint did not answer");
  }
  if (res.status >= 300) {
    await res.body?.cancel().catch(() => undefined);
    throw new AppError(502, "agent_upstream_error", `the model endpoint answered ${res.status}`);
  }
  const bytes = res.body ? await readCapped(res.body, MAX_ANSWER_BYTES) : null;
  if (!bytes) throw new AppError(502, "agent_upstream_error", "the model answer was empty or too large");
  const msg = firstMessage(bytes);
  if (!msg) throw new AppError(502, "agent_upstream_error", "the model answer was not understood");
  const tool_calls: ToolCall[] = [];
  for (const t of Array.isArray(msg.tool_calls) ? (msg.tool_calls as unknown[]) : []) {
    if (!t || typeof t !== "object" || !("id" in t) || typeof t.id !== "string" || !("function" in t)) continue;
    const f = t.function;
    if (!f || typeof f !== "object" || !("name" in f) || typeof f.name !== "string") continue;
    tool_calls.push({ id: t.id, type: "function", function: { name: f.name, arguments: "arguments" in f && typeof f.arguments === "string" ? f.arguments : "{}" } });
  }
  return { content: typeof msg.content === "string" ? msg.content : null, tool_calls };
}

/** choices[0].message of a chat completion, or null when the answer has no such object. */
function firstMessage(bytes: Uint8Array): { content?: unknown; tool_calls?: unknown } | null {
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || !("choices" in v) || !Array.isArray(v.choices)) return null;
  const first: unknown = v.choices[0];
  if (!first || typeof first !== "object" || !("message" in first)) return null;
  const m = first.message;
  return m && typeof m === "object" ? m : null;
}

const clip = (v: unknown) => {
  const text = typeof v === "string" ? v : JSON.stringify(v ?? null);
  return text.length > MAX_TOOL_TEXT ? `${text.slice(0, MAX_TOOL_TEXT)}…(truncated)` : text;
};

/**
 * Runs one tool call; returns the tool message text and what to show. A write tool is stored redacted in the
 * history. The run records each call, never its result: a read result may hold logs or data.
 */
async function runCall(x: Ctx, call: ToolCall): Promise<string> {
  const t = TOOL_BY_NAME.get(call.function.name);
  // The name comes from the model, so it is kept short and plain when there is no such tool.
  const plain = /^[a-z0-9_]{1,64}$/.test(call.function.name) ? call.function.name : "unknown";
  if (!t) {
    await event(x, { kind: "tool", status: "failed", summary: `Unknown tool ${plain}`, tool: plain, data: { error: "unknown_tool" } });
    return JSON.stringify({ error: `unknown tool ${call.function.name}` });
  }
  let args: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(call.function.arguments || "{}");
    if (v === null || typeof v !== "object" || Array.isArray(v)) throw new Error("not an object");
    args = v as Record<string, unknown>;
  } catch {
    await event(x, { kind: "tool", status: "failed", summary: `${t.summary({})}: the arguments were not an object`, tool: t.name, data: { error: "invalid_arguments" } });
    return JSON.stringify({ error: "arguments must be a JSON object" });
  }
  const about = { tool: t.name, resource: resourceOf(t, args) };
  const summary = t.summary(args);
  if (!t.write) {
    try {
      const out = await t.run(x.c, args);
      await event(x, { ...about, kind: "tool", status: "ok", summary, data: { args: redacted(t, args) } });
      return clip(out);
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      await event(x, { ...about, kind: "tool", status: "failed", summary, data: { args: redacted(t, args), error: e.code } });
      return JSON.stringify({ error: `${e.code}: ${e.message}` });
    }
  }
  if (x.auto) {
    const id = await createAction(x.c, x.convId, t, args, "done", x.runId);
    await event(x, { ...about, kind: "decision", status: "ok", summary: "Approved by the org's approval mode", actionId: id }, CONSOLE);
    const out = await execute(x.c, t, args, { actionId: id, conversationId: x.convId, approval: "auto", runId: x.runId });
    await finish(x.c, id, out);
    return clip(out.status === "done" ? { status: "done", result: out.result } : { status: "failed", error: out.error });
  }
  const id = await createAction(x.c, x.convId, t, args, "pending", x.runId);
  await event(x, { ...about, kind: "proposed", status: "pending", summary, actionId: id, data: { args: redacted(t, args) } });
  return JSON.stringify({ status: "pending_approval", action_id: id, summary });
}

/** The history keeps a write call's arguments without secret values. */
function storable(m: Wire): Wire {
  if (m.role !== "assistant" || !m.tool_calls) return m;
  return {
    ...m,
    tool_calls: m.tool_calls.map((tc) => {
      const t = TOOL_BY_NAME.get(tc.function.name);
      if (!t?.write || !t.redact) return tc;
      try {
        return { ...tc, function: { ...tc.function, arguments: JSON.stringify(redacted(t, JSON.parse(tc.function.arguments) as Record<string, unknown>)) } };
      } catch {
        return { ...tc, function: { ...tc.function, arguments: "{}" } };
      }
    }),
  };
}

export async function chat(c: A.OrgCtx, body: Record<string, unknown>): Promise<ChatResult> {
  const { deps } = c;
  if (typeof body.message !== "string" || !body.message.trim()) throw invalid({ message: "required" });
  if (body.message.length > MAX_MESSAGE) throw invalid({ message: "too_long" });
  if (body.conversation_id !== undefined && typeof body.conversation_id !== "string") throw invalid({ conversation_id: "not_string" });
  const cfg = await openConfig(deps, c.org.id);
  if (!cfg || !cfg.base_url || !cfg.model) throw conflict("agent_not_configured", "the agent is not configured for this org");
  await assertEndpoint(deps, cfg.base_url);

  const db = await dbOf(deps);
  const now = deps.now();
  let convId = body.conversation_id as string | undefined;
  let history: Wire[] = [];
  if (convId) {
    const row = await db.first<{ messages: string }>("SELECT messages FROM agent_conversations WHERE id = ? AND org_id = ? AND user_id = ?", [convId, c.org.id, c.sub.userId]);
    if (!row) throw notFound();
    history = JSON.parse(row.messages) as Wire[];
    if (history.length > MAX_HISTORY) throw conflict("conversation_too_long", "start a new conversation");
  } else {
    convId = newId("agc_", now);
    await db.run("INSERT INTO agent_conversations (id, org_id, user_id, messages, created_at, updated_at) VALUES (?, ?, ?, '[]', ?, ?)", [convId, c.org.id, c.sub.userId, now, now]);
  }

  const runId = await startRun(c, convId, body.message, cfg.model);
  const x: Ctx = { c, convId, auto: cfg.approval_mode === "auto", runId };
  const shown: ChatMessage[] = [{ role: "user", content: body.message }];
  history.push({ role: "user", content: body.message });
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const reply = await callModel(deps, cfg, history);
      history.push(storable({ role: "assistant", content: reply.content, ...(reply.tool_calls.length ? { tool_calls: reply.tool_calls } : {}) }));
      if (reply.content) {
        shown.push({ role: "assistant", content: reply.content });
        await event(x, { kind: "message", status: "ok", summary: reply.content, data: { text: reply.content }, text: MAX_TOOL_TEXT });
      }
      if (reply.tool_calls.length === 0) break;
      for (const call of reply.tool_calls) {
        const content = await runCall(x, call);
        history.push({ role: "tool", tool_call_id: call.id, content });
        shown.push({ role: "tool", content, tool: call.function.name });
      }
    }
  } catch (e) {
    await failRun(deps, c.org.id, runId, e instanceof AppError ? e.code : "turn_failed", deps.now());
    throw e;
  } finally {
    // The turn is kept even when the model fails midway, so approvals made so far stay in context.
    await db.run("UPDATE agent_conversations SET messages = ?, updated_at = ? WHERE id = ?", [JSON.stringify(history), deps.now(), convId]);
    await completeRun(deps, runId, deps.now());
  }
  return { conversation_id: convId, run_id: runId, messages: shown, pending: await pendingOf(c, convId) };
}
