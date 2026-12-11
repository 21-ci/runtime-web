// Telegram notifications: admin-only settings, the bot token never leaves the server, the org notify route needs a
// token with the notify scope, caps and rate limits, and a failing Telegram API stays a plain 502.

import { describe, expect, it } from "vitest";
import { LOAD_MONITOR_JOB, sustained } from "../../src/notify/telegram.ts";
import { runJobs } from "../../src/jobs/runner.ts";
import { errOf, world, type World } from "../apps/helpers.ts";

const BOT = "123456789:AAEhBP0av28nHKB-abcdefghijklmnopqrst";
const SEND = `https://api.telegram.org/bot${BOT}/sendMessage`;

interface Sent {
  url: string;
  body: { chat_id: string; text: string; parse_mode: string };
}

async function setup(answer: () => Response = () => Response.json({ ok: true })) {
  const w = await world();
  const sent: Sent[] = [];
  w.app.deps.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({ url: String(input), body: JSON.parse(String(init?.body)) });
    return answer();
  }) as typeof fetch;
  return { w, sent };
}

const configure = (w: World, extra: Record<string, unknown> = {}) => w.admin.call("PUT", "/api/admin/telegram", { bot_token: BOT, chat_id: "-100123", ...extra });

async function notifyToken(w: World, scopes: string[] = ["notify"]): Promise<string> {
  const res = await w.admin.call("POST", "/api/orgs/acme/tokens", { name: "cron-box", scopes });
  expect(res.status, await res.clone().text()).toBe(201);
  return ((await res.json()) as { secret: string }).secret;
}

const post = (w: World, secret: string, text: unknown, org = "acme") =>
  w.app.call("POST", `/api/orgs/${org}/notify/telegram`, { body: { text }, headers: { authorization: `Bearer ${secret}` } });

describe("telegram settings", () => {
  it("is admin-only, never returns the token, and keeps it when omitted", async () => {
    const { w } = await setup();
    const member = await w.user("m@x.test", "owner");
    expect((await member.call("GET", "/api/admin/telegram")).status).toBe(403);
    expect((await member.call("PUT", "/api/admin/telegram", { bot_token: BOT })).status).toBe(403);
    expect((await member.call("POST", "/api/admin/telegram/test")).status).toBe(403);

    const put = await configure(w);
    expect(put.status).toBe(200);
    const text = await put.text();
    expect(text).not.toContain(BOT);
    expect(JSON.parse(text)).toMatchObject({ has_token: true, chat_id: "-100123", load: { cpu_pct: 70, minutes: 5 } });
    const raw = await w.app.deps.storage.db.first<{ value: string }>("SELECT value FROM settings WHERE key = 'telegram'");
    expect(raw?.value).not.toContain(BOT);
    const audit = JSON.stringify(await w.app.deps.storage.db.all("SELECT data FROM audit"));
    expect(audit).not.toContain(BOT);
    expect(audit).not.toContain("-100123");

    const again = await w.admin.call("PUT", "/api/admin/telegram", { load: { cpu_pct: 90 }, events: { updates: false } });
    expect(await again.json()).toMatchObject({ has_token: true, events: { updates: false, security: true }, load: { cpu_pct: 90, minutes: 5 } });
  });

  it("rejects a malformed token, chat id, event and threshold with 422", async () => {
    const { w } = await setup();
    for (const body of [{ bot_token: "nope" }, { chat_id: "a b" }, { events: { bogus: true } }, { load: { cpu_pct: 101 } }, { load: { minutes: 0 } }, { load: { x: 1 } }]) {
      const res = await w.admin.call("PUT", "/api/admin/telegram", body);
      expect(res.status, JSON.stringify(body)).toBe(422);
    }
  });

  it("test send posts to the fixed host with HTML mode; a Telegram failure is 502 without the token", async () => {
    const { w, sent } = await setup();
    expect((await w.admin.call("POST", "/api/admin/telegram/test")).status).toBe(409);
    await configure(w);
    expect((await w.admin.call("POST", "/api/admin/telegram/test")).status).toBe(204);
    expect(sent[0]?.url).toBe(SEND);
    expect(sent[0]?.body).toMatchObject({ chat_id: "-100123", parse_mode: "HTML" });

    const bad = await setup(() => new Response(`bad ${BOT}`, { status: 401 }));
    await configure(bad.w);
    const res = await bad.w.admin.call("POST", "/api/admin/telegram/test");
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain(BOT);
  });

  it("a network error is a 502, not a crash", async () => {
    const { w } = await setup();
    await configure(w);
    w.app.deps.fetch = (async () => {
      throw new Error(`connect ${BOT}`);
    }) as typeof fetch;
    const res = await w.admin.call("POST", "/api/admin/telegram/test");
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain(BOT);
  });
});

describe("POST /api/orgs/:org/notify/telegram", () => {
  it("sends the text prefixed with org and token name, HTML-escaped", async () => {
    const { w, sent } = await setup();
    await configure(w);
    const secret = await notifyToken(w);
    const res = await post(w, secret, "disk <b>full</b> & rising");
    expect(res.status).toBe(204);
    expect(sent[0]?.body.text).toBe("<b>acme / cron-box</b>\ndisk &lt;b&gt;full&lt;/b&gt; &amp; rising");
  });

  it("refuses a token without the notify scope, a session user, no credentials, and another org's token", async () => {
    const { w, sent } = await setup();
    await configure(w);
    const plain = await notifyToken(w, ["services:read"]);
    expect((await post(w, plain, "hi")).status).toBe(403);
    expect((await w.admin.call("POST", "/api/orgs/acme/notify/telegram", { text: "hi" })).status).toBe(403);
    expect((await w.app.call("POST", "/api/orgs/acme/notify/telegram", { body: { text: "hi" } })).status).toBe(403); // origin check: no credentials at all
    expect((await post(w, "bogus-secret", "hi")).status).toBe(401);
    const good = await notifyToken(w);
    await w.addOrg("beta");
    expect((await post(w, good, "hi", "beta")).status).toBe(404);
    expect(sent).toEqual([]);
  });

  it("422 for missing and oversize text", async () => {
    const { w, sent } = await setup();
    await configure(w);
    const secret = await notifyToken(w);
    expect((await post(w, secret, "")).status).toBe(422);
    expect((await post(w, secret, 5)).status).toBe(422);
    const big = await post(w, secret, "x".repeat(1001));
    expect(big.status).toBe(422);
    expect((await errOf(big)).code).toBe("invalid");
    expect(sent).toEqual([]);
  });

  it("429 past the per-org rate limit, with Retry-After", async () => {
    const { w, sent } = await setup();
    await configure(w);
    const secret = await notifyToken(w);
    for (let i = 0; i < 10; i++) expect((await post(w, secret, `m${i}`)).status).toBe(204);
    const res = await post(w, secret, "one too many");
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBeTruthy();
    expect(sent).toHaveLength(10);
  });

  it("409 when Telegram is not configured; 502 when Telegram refuses", async () => {
    const { w } = await setup(() => new Response("no", { status: 400 }));
    const secret = await notifyToken(w);
    expect((await post(w, secret, "hi")).status).toBe(409);
    await configure(w);
    const res = await post(w, secret, "hi");
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain(BOT);
  });
});

describe("load monitor", () => {
  const point = (ts: number, cpu: number | null) => ({ ts, cpu_pct: cpu, load1: null, mem_committed: null, disk_free: null, rx: null, tx: null });

  it("sustained needs every point over the limit and the window covered", () => {
    const now = 600_000;
    const pts = (v: (number | null)[]) => v.map((x, i) => ({ ts: now - (v.length - 1 - i) * 60_000, v: x }));
    expect(sustained(pts([80, 80, 80, 80, 80, 80]), now, 5, 60_000, 70)).toBe(true);
    expect(sustained(pts([80, 80, 60, 80, 80, 80]), now, 5, 60_000, 70)).toBe(false);
    expect(sustained(pts([80, 80, 80]), now, 5, 60_000, 70)).toBe(false);
    expect(sustained(pts([80, null, 80, 80, 80, 80]), now, 5, 60_000, 70)).toBe(false);
    expect(sustained([], now, 5, 60_000, 70)).toBe(false);
  });

  it("alerts once per cooldown when CPU stays over the threshold, and not when the event is off", async () => {
    const { w, sent } = await setup();
    await configure(w);
    const now = w.app.deps.now();
    w.fake.nodeSeries = Array.from({ length: 8 }, (_, i) => point(now - (7 - i) * 60_000, 95));
    await runJobs(w.app.deps, [LOAD_MONITOR_JOB]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body.text).toContain("High CPU");
    w.app.tick(2 * 60_000);
    await runJobs(w.app.deps, [LOAD_MONITOR_JOB]);
    expect(sent).toHaveLength(1);

    const off = await setup();
    await configure(off.w, { events: { load: false } });
    const t = off.w.app.deps.now();
    off.w.fake.nodeSeries = Array.from({ length: 8 }, (_, i) => point(t - (7 - i) * 60_000, 95));
    await runJobs(off.w.app.deps, [LOAD_MONITOR_JOB]);
    expect(off.sent).toEqual([]);
  });

  it("stays quiet when CPU dips inside the window", async () => {
    const { w, sent } = await setup();
    await configure(w);
    const now = w.app.deps.now();
    w.fake.nodeSeries = Array.from({ length: 8 }, (_, i) => point(now - (7 - i) * 60_000, i === 5 ? 10 : 95));
    await runJobs(w.app.deps, [LOAD_MONITOR_JOB]);
    expect(sent).toEqual([]);
  });
});
