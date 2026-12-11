import { describe, expect, it } from "vitest";
import { createApp, errOf, world, type World } from "../apps/helpers.ts";
import type { Client } from "../auth/helpers.ts";

const ORG = "/api/orgs/acme/agent";
const BASE = "https://llm.example.com/v1";

type Reply = { content?: string; tool_calls?: { name: string; args: unknown }[] };

/** An OpenAI-compatible endpoint that answers from a script and records requests. */
class FakeLlm {
  script: Reply[] = [];
  requests: { url: string; auth: string | null; redirect: string | undefined; body: { messages: { role: string; content: string | null }[]; tools: unknown[] } }[] = [];
  fetch: typeof fetch = async (input, init) => {
    const u = new URL(String(input));
    if (u.hostname === "cloudflare-dns.com") {
      const v6 = u.searchParams.get("type") === "AAAA";
      return Response.json({ Status: 0, Answer: v6 ? [] : [{ type: 1, data: "93.184.216.34" }] });
    }
    this.requests.push({
      url: String(input),
      auth: new Headers(init?.headers).get("authorization"),
      redirect: init?.redirect,
      body: JSON.parse(String(init?.body)) as FakeLlm["requests"][number]["body"],
    });
    const r = this.script.shift() ?? { content: "done" };
    const message = {
      content: r.content ?? null,
      ...(r.tool_calls ? { tool_calls: r.tool_calls.map((t, i) => ({ id: `call_${this.requests.length}_${i}`, type: "function", function: { name: t.name, arguments: JSON.stringify(t.args) } })) } : {}),
    };
    return Response.json({ choices: [{ message }] });
  };
}

interface Env {
  w: World;
  llm: FakeLlm;
  owner: Client;
}

async function setup(mode: "manual" | "auto" = "manual"): Promise<Env> {
  const llm = new FakeLlm();
  const w = await world({ fetch: llm.fetch });
  const owner = await w.user("owner@example.com", "owner");
  const res = await owner.call("PUT", `${ORG}/config`, { base_url: BASE, model: "m1", api_key: "sk-secret", approval_mode: mode });
  expect(res.status, await res.clone().text()).toBe(200);
  return { w, llm, owner };
}

interface ChatOut {
  conversation_id: string;
  messages: { role: string; content: string; tool?: string }[];
  pending: { id: string; tool: string; args: Record<string, unknown>; summary: string }[];
}

const chat = async (c: Client, message: string, conversation_id?: string): Promise<ChatOut> => {
  const res = await c.call("POST", `${ORG}/chat`, { message, ...(conversation_id ? { conversation_id } : {}) });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as ChatOut;
};

const appExists = async (e: Env, slug: string) => (await e.owner.call("GET", `/api/orgs/acme/apps/${slug}`)).status === 200;
const audits = async (e: Env) =>
  e.w.app.deps.storage.db.all<{ action: string; data: string }>("SELECT action, data FROM audit WHERE action LIKE 'agent.%' ORDER BY ts, rowid");

describe("agent config", () => {
  it("defaults to manual and never returns the key", async () => {
    const llm = new FakeLlm();
    const w = await world({ fetch: llm.fetch });
    const owner = await w.user("owner@example.com", "owner");
    expect(await (await owner.call("GET", `${ORG}/config`)).json()).toEqual({ base_url: "", model: "", has_key: false, approval_mode: "manual" });
    const put = await owner.call("PUT", `${ORG}/config`, { base_url: BASE, model: "m1", api_key: "sk-secret" });
    const text = await put.text();
    expect(JSON.parse(text)).toEqual({ base_url: BASE, model: "m1", has_key: true, approval_mode: "manual" });
    expect(text).not.toContain("sk-secret");
    // A later save without api_key keeps the key.
    await owner.call("PUT", `${ORG}/config`, { model: "m2" });
    expect(await (await owner.call("GET", `${ORG}/config`)).json()).toMatchObject({ model: "m2", has_key: true });
  });

  it("is for org admins only and refuses private endpoints", async () => {
    const { w, owner } = await setup();
    const member = await w.user("m@example.com", "member");
    expect((await member.call("GET", `${ORG}/config`)).status).toBe(403);
    expect((await member.call("POST", `${ORG}/chat`, { message: "hi" })).status).toBe(403);
    for (const base_url of ["http://llm.example.com/v1", "https://127.0.0.1/v1", "https://user:pw@llm.example.com/v1"]) {
      const res = await owner.call("PUT", `${ORG}/config`, { base_url, model: "m" });
      expect(res.status, base_url).toBe(422);
    }
  });
});

describe("agent chat", () => {
  it("runs read tools at once and sends the key without following redirects", async () => {
    const e = await setup();
    await createApp(e.owner);
    e.llm.script = [{ tool_calls: [{ name: "list_apps", args: {} }] }, { content: "You have one app." }];
    const out = await chat(e.owner, "what apps do I have?");
    expect(out.pending).toEqual([]);
    expect(out.messages.map((m) => m.role)).toEqual(["user", "tool", "assistant"]);
    expect(out.messages[1]).toMatchObject({ tool: "list_apps" });
    expect(out.messages[1]?.content).toContain("hello");
    expect(out.messages[2]?.content).toBe("You have one app.");
    expect(e.llm.requests[0]).toMatchObject({ url: `${BASE}/chat/completions`, auth: "Bearer sk-secret", redirect: "manual" });
    expect(e.llm.requests[0]?.body.tools.length).toBeGreaterThan(10);
    // The second request carries the tool result back.
    expect(e.llm.requests[1]?.body.messages.at(-1)?.role).toBe("tool");
  });

  it("holds a write for approval, then runs it under the caller and audits it", async () => {
    const e = await setup();
    e.llm.script = [
      { tool_calls: [{ name: "create_app", args: { project: "default", environment: "production", slug: "made", template: "http" } }] },
      { content: "Waiting for approval." },
    ];
    const out = await chat(e.owner, "create app made");
    expect(out.pending).toHaveLength(1);
    expect(out.pending[0]).toMatchObject({ tool: "create_app", args: { slug: "made" } });
    expect(out.messages[1]?.content).toContain("pending_approval");
    expect(await appExists(e, "made")).toBe(false);

    const id = out.pending[0]?.id ?? "";
    const res = await e.owner.call("POST", `${ORG}/actions/${id}/approve`);
    expect(await res.json()).toMatchObject({ status: "done" });
    expect(await appExists(e, "made")).toBe(true);
    // Decided once only.
    expect((await e.owner.call("POST", `${ORG}/actions/${id}/approve`)).status).toBe(409);
    expect((await e.owner.call("POST", `${ORG}/actions/${id}/reject`)).status).toBe(409);

    const log = await audits(e);
    expect(log.map((a) => a.action)).toEqual(["agent.config", "agent.action.execute"]);
    expect(JSON.parse(log[1]?.data ?? "{}")).toMatchObject({ tool: "create_app", approval: "manual", status: "done", action_id: id });

    // The next turn tells the model how the user decided.
    e.llm.script = [{ content: "ok" }];
    await chat(e.owner, "thanks", out.conversation_id);
    expect(e.llm.requests.at(-1)?.body.messages.some((m) => m.content?.includes(`Action ${id}`) && m.content.includes("done"))).toBe(true);
  });

  it("rejecting runs nothing", async () => {
    const e = await setup();
    e.llm.script = [{ tool_calls: [{ name: "create_project", args: { slug: "nope" } }] }, { content: "ok" }];
    const out = await chat(e.owner, "make a project");
    const id = out.pending[0]?.id ?? "";
    expect(await (await e.owner.call("POST", `${ORG}/actions/${id}/reject`)).json()).toEqual({ status: "rejected" });
    expect((await e.owner.call("GET", "/api/orgs/acme/projects/nope")).status).toBe(404);
    expect((await audits(e)).map((a) => a.action)).toContain("agent.action.reject");
  });

  it("auto mode runs writes immediately and still audits them", async () => {
    const e = await setup("auto");
    e.llm.script = [
      { tool_calls: [{ name: "create_app", args: { project: "default", environment: "production", slug: "auto1", template: "http" } }] },
      { content: "Created." },
    ];
    const out = await chat(e.owner, "create auto1");
    expect(out.pending).toEqual([]);
    expect(await appExists(e, "auto1")).toBe(true);
    const row = (await audits(e)).find((a) => a.action === "agent.action.execute");
    expect(JSON.parse(row?.data ?? "{}")).toMatchObject({ approval: "auto", status: "done", tool: "create_app" });
  });

  it("re-checks permissions when the action runs", async () => {
    const e = await setup();
    const admin = await e.w.user("agent-admin@example.com", "admin");
    expect((await admin.call("PUT", `${ORG}/config`, { model: "m1" })).status).toBe(200);
    e.llm.script = [{ tool_calls: [{ name: "create_project", args: { slug: "later" } }] }, { content: "ok" }];
    const out = await chat(admin, "make project later");
    const id = out.pending[0]?.id ?? "";
    // The proposer is demoted before approving.
    await e.w.app.deps.storage.db.run("UPDATE members SET role = 'member' WHERE org_id = ? AND user_id IN (SELECT id FROM users WHERE email = ?)", [e.w.org.id, "agent-admin@example.com"]);
    expect((await admin.call("POST", `${ORG}/actions/${id}/approve`)).status).toBe(403);
    // Another admin cannot decide someone else's action.
    expect((await e.owner.call("POST", `${ORG}/actions/${id}/approve`)).status).toBe(404);
    expect((await e.owner.call("GET", "/api/orgs/acme/projects/later")).status).toBe(404);
  });

  it("a failed action reports the error and is audited", async () => {
    const e = await setup("auto");
    e.llm.script = [{ tool_calls: [{ name: "delete_app", args: { app: "ghost" } }] }, { content: "It does not exist." }];
    const out = await chat(e.owner, "delete ghost");
    expect(out.messages[1]?.content).toContain("failed");
    const row = (await audits(e)).find((a) => a.action === "agent.action.execute");
    expect(JSON.parse(row?.data ?? "{}")).toMatchObject({ status: "failed" });
  });

  it("never shows env values to the model or the audit log, shows them only to the approver, and applies them on approval", async () => {
    const e = await setup();
    await createApp(e.owner);
    e.llm.script = [{ tool_calls: [{ name: "set_env_vars", args: { app: "hello", set: { API_TOKEN: "hunter2-value" } } }] }, { content: "pending" }];
    const out = await chat(e.owner, "set the token");
    expect(JSON.stringify(out.messages)).not.toContain("hunter2-value");
    expect(out.pending[0]?.args).toEqual({ app: "hello", set: { API_TOKEN: "hunter2-value" }, overwrites: [] });
    const id = out.pending[0]?.id ?? "";
    expect(await (await e.owner.call("POST", `${ORG}/actions/${id}/approve`)).json()).toMatchObject({ status: "done" });
    const env = (await (await e.owner.call("GET", "/api/orgs/acme/apps/hello/env")).json()) as { env: Record<string, string> };
    expect(env.env.API_TOKEN).toBe("hunter2-value");
    const stored = await e.w.app.deps.storage.db.all<{ messages: string }>("SELECT messages FROM agent_conversations");
    expect(JSON.stringify(stored)).not.toContain("hunter2-value");
    expect(JSON.stringify(await audits(e))).not.toContain("hunter2-value");
  });

  it("answers 409 before configuration and 404 for another user's conversation", async () => {
    const llm = new FakeLlm();
    const w = await world({ fetch: llm.fetch });
    const owner = await w.user("owner@example.com", "owner");
    const res = await owner.call("POST", `${ORG}/chat`, { message: "hi" });
    expect(res.status).toBe(409);
    expect((await errOf(res)).code).toBe("agent_not_configured");

    const e = await setup();
    const out = await chat(e.owner, "hello");
    const other = await e.w.user("o2@example.com", "admin");
    const stolen = await other.call("POST", `${ORG}/chat`, { message: "hi", conversation_id: out.conversation_id });
    expect(stolen.status).toBe(404);
  });
});
