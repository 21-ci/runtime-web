// Telegram notifications for the instance. The bot token is sealed in `settings` and never returned; the chat id and
// the per-event switches are plain. Every send goes to the fixed host api.telegram.org with a timeout, no redirects,
// and an HTML-escaped body. Neither the token nor Telegram's answer reaches a log, an error message or the audit log:
// callers only see a status class.
//
// Limits (std:kv, fixed windows): one dedupe key per event (a repeat inside its window is dropped) and one global cap
// per minute, so a loop elsewhere cannot flood the chat.

import type { Deps } from "../app.ts";
import { dbOf, sealerOf } from "../auth/types.ts";
import { sha256Hex } from "../crypto/hash.ts";
import { base64url } from "../crypto/random.ts";
import { AppError, invalid } from "../http/errors.ts";
import { BudgetExhausted } from "../jobs/budget.ts";
import type { Job } from "../jobs/runner.ts";
import { rtOf } from "../keys/keys.ts";
import { isNotFound } from "../runtime/client.ts";

const KEY = "telegram";
const TOKEN_CTX = "telegram.bot_token";
const API_HOST = "https://api.telegram.org";
const SEND_TIMEOUT_MS = 5_000;
/** Messages per minute the instance sends in total. */
export const GLOBAL_PER_MINUTE = 20;
const DEFAULT_DEDUPE_S = 6 * 3600;
const MAX_TEXT = 3500;
export const EVENTS = ["security", "updates", "load"] as const;
export type TelegramEvent = (typeof EVENTS)[number];

const BOT_TOKEN_RE = /^\d{1,20}:[A-Za-z0-9_-]{20,100}$/;
const CHAT_ID_RE = /^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/;
const enc = new TextEncoder();
const dec = new TextDecoder();

type D = Pick<Deps, "storage" | "config" | "now" | "fetch">;

export interface LoadThresholds {
  /** Percent of the node's CPU; 0 turns the check off. */
  cpu_pct: number;
  /** Percent of the node's memory budget; 0 turns the check off. */
  mem_pct: number;
  /** How long a figure must stay over its threshold. */
  minutes: number;
  /** Quiet period after an alert for the same figure. */
  cooldown_minutes: number;
}

interface Stored {
  token_sealed: string | null;
  chat_id: string;
  events: Record<TelegramEvent, boolean>;
  load: LoadThresholds;
}

export interface TelegramView {
  has_token: boolean;
  chat_id: string;
  events: Record<TelegramEvent, boolean>;
  load: LoadThresholds;
}

const DEFAULTS: Stored = {
  token_sealed: null,
  chat_id: "",
  events: { security: true, updates: true, load: true },
  load: { cpu_pct: 70, mem_pct: 85, minutes: 5, cooldown_minutes: 60 },
};

async function stored(deps: D): Promise<Stored> {
  const r = await (await dbOf(deps)).first<{ value: string }>("SELECT value FROM settings WHERE key = ?", [KEY]);
  if (!r) return DEFAULTS;
  const s = JSON.parse(r.value) as Partial<Stored>;
  return { ...DEFAULTS, ...s, events: { ...DEFAULTS.events, ...s.events }, load: { ...DEFAULTS.load, ...s.load } };
}

const view = (s: Stored): TelegramView => ({ has_token: !!s.token_sealed, chat_id: s.chat_id, events: s.events, load: s.load });

export async function getTelegram(deps: D): Promise<TelegramView> {
  return view(await stored(deps));
}

const num = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

export interface TelegramPatch {
  bot_token?: string;
  chat_id?: string;
  events?: Partial<Record<TelegramEvent, boolean>>;
  load?: Partial<LoadThresholds>;
}

/** Validates a PUT body into a patch; throws 422 naming the fields. */
export function parseTelegramPatch(body: unknown): TelegramPatch {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const errs: Record<string, string> = {};
  const out: TelegramPatch = {};
  if (b.bot_token !== undefined) {
    if (typeof b.bot_token !== "string" || !BOT_TOKEN_RE.test(b.bot_token)) errs.bot_token = "pattern";
    else out.bot_token = b.bot_token;
  }
  if (b.chat_id !== undefined) {
    if (typeof b.chat_id !== "string" || !CHAT_ID_RE.test(b.chat_id)) errs.chat_id = "pattern";
    else out.chat_id = b.chat_id;
  }
  if (b.events !== undefined) {
    const e = b.events as Record<string, unknown> | null;
    if (typeof e !== "object" || e === null || Object.keys(e).some((k) => !(EVENTS as readonly string[]).includes(k) || typeof e[k] !== "boolean")) errs.events = "must_be_boolean_map";
    else out.events = e as Partial<Record<TelegramEvent, boolean>>;
  }
  if (b.load !== undefined) {
    const l = b.load as Record<string, unknown> | null;
    const ranges: Record<keyof LoadThresholds, [number, number]> = { cpu_pct: [0, 100], mem_pct: [0, 100], minutes: [1, 1440], cooldown_minutes: [1, 10080] };
    if (typeof l !== "object" || l === null) errs.load = "invalid";
    else {
      const patch: Partial<LoadThresholds> = {};
      for (const [k, v] of Object.entries(l)) {
        const r = ranges[k as keyof LoadThresholds];
        if (!r || !num(v, r[0], r[1])) errs[`load.${k}`] = "out_of_range";
        else patch[k as keyof LoadThresholds] = v;
      }
      out.load = patch;
    }
  }
  if (Object.keys(errs).length) throw invalid(errs);
  return out;
}

export async function putTelegram(deps: D, p: TelegramPatch): Promise<TelegramView> {
  const cur = await stored(deps);
  const next: Stored = { ...cur, events: { ...cur.events, ...p.events }, load: { ...cur.load, ...p.load } };
  if (p.chat_id !== undefined) next.chat_id = p.chat_id;
  if (p.bot_token !== undefined) next.token_sealed = base64url(await (await sealerOf(deps)).seal(enc.encode(p.bot_token), TOKEN_CTX));
  await (await dbOf(deps)).run("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [KEY, JSON.stringify(next)]);
  return view(next);
}

export const escapeHtml = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export type SendResult = "sent" | "skipped" | "deduped" | "rate_limited" | "failed";

/** One POST to Telegram. The result is a class only; nothing from the request or the answer is kept. */
async function post(deps: D, s: Stored, html: string): Promise<boolean> {
  if (!s.token_sealed || !s.chat_id) return false;
  const token = dec.decode(await (await sealerOf(deps)).open(new Uint8Array(Buffer.from(s.token_sealed, "base64url")), TOKEN_CTX));
  const f = deps.fetch ?? globalThis.fetch.bind(globalThis);
  try {
    const res = await f(`${API_HOST}/bot${token}/sendMessage`, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: s.chat_id, text: html.slice(0, 4000), parse_mode: "HTML", disable_web_page_preview: true }),
    });
    await res.body?.cancel().catch(() => undefined);
    return res.ok;
  } catch (e) {
    if (e instanceof BudgetExhausted) throw e;
    return false;
  }
}

async function globalAllowed(deps: D): Promise<boolean> {
  const minute = Math.floor(deps.now() / 60_000);
  return (await deps.storage.kv.incr(`tg:g:${minute}`, 1, { ttlSeconds: 120 })) <= GLOBAL_PER_MINUTE;
}

export interface Notice {
  event: TelegramEvent;
  /** Identity of the thing reported; a repeat inside the window is dropped. */
  key: string;
  /** Plain text; escaped here. */
  text: string;
  dedupeSeconds?: number;
}

/**
 * Sends one event notification if Telegram is configured and the event is on. Never throws, except that an
 * exhausted tick budget passes through so the runner can stop.
 */
export async function notify(deps: D, n: Notice): Promise<SendResult> {
  try {
    const s = await stored(deps);
    if (!s.token_sealed || !s.chat_id || !s.events[n.event]) return "skipped";
    const dk = `tg:d:${await sha256Hex(`${n.event}|${n.key}`)}`;
    if ((await deps.storage.kv.get(dk)) !== null) return "deduped";
    if (!(await globalAllowed(deps))) return "rate_limited";
    if (!(await post(deps, s, escapeHtml(n.text).slice(0, MAX_TEXT)))) return "failed";
    await deps.storage.kv.set(dk, 1, { ttlSeconds: n.dedupeSeconds ?? DEFAULT_DEDUPE_S });
    return "sent";
  } catch (e) {
    if (e instanceof BudgetExhausted) throw e;
    console.error("telegram notify failed");
    return "failed";
  }
}

/** The admin's test button: ignores the switches and the dedupe, keeps the global cap. */
export async function sendTest(deps: D): Promise<void> {
  const s = await stored(deps);
  if (!s.token_sealed || !s.chat_id) throw new AppError(409, "telegram_not_configured", "Telegram is not configured");
  if (!(await globalAllowed(deps))) throw new AppError(429, "rate_limited", "too many messages, try again later", { retry_after: 60 });
  if (!(await post(deps, s, "✅ Runtime Web: test message"))) throw new AppError(502, "telegram_unavailable", "Telegram did not accept the message");
}

export const ORG_PER_MINUTE = 10;
export const ORG_TEXT_MAX = 1000;

/** A message from a local service of an org: prefixed with the org and token name, capped per org per minute. */
export async function sendFromOrg(deps: D, org: { id: string; slug: string }, source: string, text: string): Promise<void> {
  const s = await stored(deps);
  if (!s.token_sealed || !s.chat_id) throw new AppError(409, "telegram_not_configured", "Telegram is not configured");
  const minute = Math.floor(deps.now() / 60_000);
  if ((await deps.storage.kv.incr(`tg:org:${org.id}:${minute}`, 1, { ttlSeconds: 120 })) > ORG_PER_MINUTE) {
    throw new AppError(429, "rate_limited", "too many messages, try again later", { retry_after: Math.max(1, Math.ceil(((minute + 1) * 60_000 - deps.now()) / 1000)) });
  }
  if (!(await globalAllowed(deps))) throw new AppError(429, "rate_limited", "too many messages, try again later", { retry_after: 60 });
  const html = `<b>${escapeHtml(org.slug)} / ${escapeHtml(source)}</b>\n${escapeHtml(text)}`;
  if (!(await post(deps, s, html))) throw new AppError(502, "telegram_unavailable", "Telegram did not accept the message");
}

// ---- load monitor ----

/** Whether every point of the last `minutes` is over `limit` and the points cover that span. */
export function sustained(points: { ts: number; v: number | null }[], now: number, minutes: number, stepMs: number, limit: number): boolean {
  const since = now - minutes * 60_000;
  const win = points.filter((p) => p.ts >= since);
  if (win.length === 0) return false;
  const oldest = Math.min(...win.map((p) => p.ts));
  if (oldest > since + stepMs * 1.5) return false;
  return win.every((p) => p.v !== null && p.v > limit);
}

export const LOAD_MONITOR_JOB: Job = {
  name: "telegram_load",
  everyMs: 60_000,
  run: async ({ deps }) => {
    const s = await stored(deps);
    if (!s.token_sealed || !s.chat_id || !s.events.load || !deps.rtctl) return undefined;
    const { cpu_pct, mem_pct, minutes, cooldown_minutes } = s.load;
    if (cpu_pct <= 0 && mem_pct <= 0) return undefined;
    const cli = rtOf(deps as Deps).op();
    let series;
    try {
      series = await cli.nodeSeries("1h");
    } catch (e) {
      if (isNotFound(e)) return undefined;
      throw e;
    }
    const now = deps.now();
    const stepMs = series.step_s * 1000;
    const alert = (kind: string, text: string) => notify(deps, { event: "load", key: kind, text, dedupeSeconds: cooldown_minutes * 60 });
    if (cpu_pct > 0 && sustained(series.points.map((p) => ({ ts: p.ts, v: p.cpu_pct })), now, minutes, stepMs, cpu_pct)) {
      await alert("cpu", `High CPU: the node has been above ${cpu_pct}% for ${minutes} min.`);
    }
    if (mem_pct > 0) {
      const budget = (await cli.nodeStatus()).memory as { budget_bytes?: unknown } | null;
      const total = typeof budget?.budget_bytes === "number" && budget.budget_bytes > 0 ? budget.budget_bytes : 0;
      if (total > 0) {
        const pts = series.points.map((p) => ({ ts: p.ts, v: p.mem_committed === null ? null : (p.mem_committed / total) * 100 }));
        if (sustained(pts, now, minutes, stepMs, mem_pct)) await alert("mem", `High memory: committed memory has been above ${mem_pct}% of the budget for ${minutes} min.`);
      }
    }
    return undefined;
  },
};
