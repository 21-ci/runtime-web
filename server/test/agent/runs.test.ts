import { describe, expect, it } from "vitest";
import { createApp, errOf, world, type World } from "../apps/helpers.ts";
import { addUser, signIn, type Client } from "../auth/helpers.ts";

const ORG = "/api/orgs/acme/agent";
const BASE = "https://llm.example.com/v1";

type Reply = { content?: string; tool_calls?: { name: string; args: unknown }[] };

/** An OpenAI-compatible endpoint that answers from a script, or refuses every completion when asked to. */
class ScriptedLlm {
  script: Reply[] = [];
  refuse = false;
  private requests = 0;
  fetch: typeof fetch = async (input) => {
    const u = new URL(String(input));
    if (u.hostname === "cloudflare-dns.com") {
      const v6 = u.searchParams.get("type") === "AAAA";
      return Response.json({ Status: 0, Answer: v6 ? [] : [{ type: 1, data: "93.184.216.34" }] });
    }
    if (this.refuse) throw new TypeError("connection refused");
    const r = this.script.shift() ?? { content: "done" };
    this.requests++;
    const message = {
      content: r.content ?? null,
      ...(r.tool_calls
        ? { tool_calls: r.tool_calls.map((t, i) => ({ id: `call_${this.requests}_${i}`, type: "function", function: { name: t.name, arguments: JSON.stringify(t.args) } })) }
        : {}),
    };
    return Response.json({ choices: [{ message }] });
  };
}

interface Env {
  w: World;
  llm: ScriptedLlm;
  owner: Client;
}

async function setup(mode: "manual" | "auto" = "manual"): Promise<Env> {
  const llm = new ScriptedLlm();
  const w = await world({ fetch: llm.fetch });
  const owner = await w.user("owner@example.com", "owner");
  const res = await owner.call("PUT", `${ORG}/config`, { base_url: BASE, model: "m1", api_key: "sk-secret", approval_mode: mode });
  expect(res.status, await res.clone().text()).toBe(200);
  return { w, llm, owner };
}

type Event = {
  id: string;
  seq: number;
  kind: string;
  status: string;
  tool: string | null;
  action_id: string | null;
  resource: { type: string; id: string } | null;
  version: number | null;
  summary: string;
  data: Record<string, unknown>;
  actor: { type: string; id: string; name?: string };
};

type Run = {
  id: string;
  status: string;
  outcome: string | null;
  error: string | null;
  message: string;
  subject: string;
  counts: Record<string, number>;
  deploy: Record<string, unknown> | null;
  last_event_seq: number;
};

type Change = { path: string; before: unknown; after: unknown; secret?: boolean };

const get = async <T>(c: Client, path: string): Promise<T> => {
  const res = await c.call("GET", path);
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as T;
};
const eventsOf = (c: Client, run: string, q = "") => get<{ items: Event[]; next_after: number | null }>(c, `${ORG}/runs/${run}/events${q}`);
const runOf = (c: Client, run: string) => get<Run>(c, `${ORG}/runs/${run}`);
const diffOf = (c: Client, id: string) => get<{ changes: Change[]; stale: boolean }>(c, `${ORG}/actions/${id}/diff`);
const steps = (items: Event[]) => items.map((x) => `${x.kind}:${x.status}`);

async function chat(c: Client, message: string): Promise<{ run_id: string; pending: { id: string; tool: string }[] }> {
  const res = await c.call("POST", `${ORG}/chat`, { message });
  expect(res.status, await res.clone().text()).toBe(200);
  return (await res.json()) as { run_id: string; pending: { id: string; tool: string }[] };
}

const newApp = { project: "default", environment: "production", slug: "made", template: "http" };

describe("agent runs", () => {
  it("keeps a turn's events across reads, in server order, and never sends one twice", async () => {
    const e = await setup();
    await createApp(e.owner);
    e.llm.script = [{ tool_calls: [{ name: "list_apps", args: {} }] }, { content: "You have one app." }];
    const { run_id } = await chat(e.owner, "what apps do I have?");

    const first = await eventsOf(e.owner, run_id);
    expect(first.items.map((x) => [x.seq, x.kind, x.status])).toEqual([
      [1, "intent", "ok"],
      [2, "tool", "ok"],
      [3, "message", "ok"],
    ]);
    expect(first.items[0]).toMatchObject({ id: `${run_id}:1`, actor: { type: "human" }, summary: "what apps do I have?" });
    // A read tool is recorded by its call, never by what it read.
    expect(first.items[1]).toMatchObject({ tool: "list_apps", actor: { type: "agent" }, data: { args: {} } });
    expect(first.next_after).toBeNull();

    // A reconnect from the second event gets only what follows it.
    const next = await eventsOf(e.owner, run_id, "?after=2");
    expect(next.items.map((x) => x.seq)).toEqual([3]);
    expect(next.next_after).toBeNull();
    expect((await eventsOf(e.owner, run_id, "?after=3")).items).toEqual([]);

    expect(await runOf(e.owner, run_id)).toMatchObject({
      status: "finished",
      outcome: "answered",
      message: "what apps do I have?",
      subject: "List apps",
      counts: { pending: 0, applied: 0, failed: 0, rejected: 0 },
      deploy: null,
      last_event_seq: 3,
    });
    expect(await get(e.owner, `${ORG}/runs`)).toMatchObject({ items: [{ id: run_id }], next_cursor: null });
  });

  it("follows an approved deploy from the proposal to the build, the activation and the health", async () => {
    const e = await setup();
    e.llm.script = [{ tool_calls: [{ name: "create_app", args: newApp }] }, { content: "Waiting for approval." }];
    const { run_id, pending } = await chat(e.owner, "create app made");
    expect(steps((await eventsOf(e.owner, run_id)).items)).toEqual(["intent:ok", "proposed:pending", "message:ok"]);
    expect(await runOf(e.owner, run_id)).toMatchObject({ status: "waiting", outcome: null, counts: { pending: 1 } });

    const id = pending[0]?.id ?? "";
    expect(await (await e.owner.call("POST", `${ORG}/actions/${id}/approve`)).json()).toMatchObject({ status: "done" });

    // Everything already true of the version is recorded by the first read after the approval.
    let ev = (await eventsOf(e.owner, run_id)).items;
    expect(steps(ev)).toEqual(["intent:ok", "proposed:pending", "message:ok", "decision:ok", "execution:ok", "build:ok", "activation:ok"]);
    expect(ev[3]).toMatchObject({ actor: { type: "human" }, action_id: id, resource: { type: "app", id: "made" } });
    expect(ev[4]).toMatchObject({ tool: "create_app", action_id: id, version: 1 });
    expect(ev.slice(5).every((x) => x.actor.type === "system" && x.version === 1 && x.resource?.id === "made")).toBe(true);
    expect(await runOf(e.owner, run_id)).toMatchObject({
      status: "finished",
      outcome: "applied",
      deploy: { app: "made", version: 1, build: "ready", live: true, health: null, done: false },
    });

    // Health waits a minute after the activation, then reports what the node counted.
    e.w.app.tick(61_000);
    ev = (await eventsOf(e.owner, run_id)).items;
    expect(ev.at(-1)).toMatchObject({ kind: "health", status: "errors", data: { requests: 3, errors: 1 } });
    expect((await runOf(e.owner, run_id)).deploy).toMatchObject({ health: { requests: 3, errors: 1 }, done: true });
    // A finished follow records nothing more.
    e.w.app.tick(61_000);
    expect((await eventsOf(e.owner, run_id)).items).toHaveLength(ev.length);
  });

  it("runs an approved action once, however often the approval is retried", async () => {
    const e = await setup();
    e.llm.script = [{ tool_calls: [{ name: "create_project", args: { slug: "once" } }] }, { content: "ok" }];
    const { run_id, pending } = await chat(e.owner, "make project once");
    const id = pending[0]?.id ?? "";
    expect((await e.owner.call("POST", `${ORG}/actions/${id}/approve`)).status).toBe(200);
    expect((await e.owner.call("POST", `${ORG}/actions/${id}/approve`)).status).toBe(409);
    expect((await e.owner.call("POST", `${ORG}/actions/${id}/reject`)).status).toBe(409);
    expect((await eventsOf(e.owner, run_id)).items.filter((x) => x.kind === "execution")).toHaveLength(1);
    expect(await runOf(e.owner, run_id)).toMatchObject({ status: "finished", outcome: "applied", counts: { pending: 0, applied: 1 } });
  });

  it("ends a rejected proposal as rejected, and nothing runs", async () => {
    const e = await setup();
    e.llm.script = [{ tool_calls: [{ name: "create_project", args: { slug: "nope" } }] }, { content: "ok" }];
    const { run_id, pending } = await chat(e.owner, "make project nope");
    expect((await e.owner.call("POST", `${ORG}/actions/${pending[0]?.id}/reject`)).status).toBe(200);
    expect(steps((await eventsOf(e.owner, run_id)).items)).toEqual(["intent:ok", "proposed:pending", "message:ok", "decision:rejected"]);
    expect(await runOf(e.owner, run_id)).toMatchObject({ status: "finished", outcome: "rejected", counts: { rejected: 1 } });
  });

  it("records an automatic approval as the console's decision, not a person's", async () => {
    const e = await setup("auto");
    e.llm.script = [{ tool_calls: [{ name: "create_app", args: { ...newApp, slug: "auto1" } }] }, { content: "Created." }];
    const { run_id } = await chat(e.owner, "create auto1");
    const ev = (await eventsOf(e.owner, run_id)).items;
    expect(ev.find((x) => x.kind === "decision")).toMatchObject({ actor: { type: "system" }, status: "ok" });
    expect(ev.some((x) => x.kind === "proposed")).toBe(false);
    expect(await runOf(e.owner, run_id)).toMatchObject({ status: "finished", outcome: "applied" });
  });

  it("does not run an approval when its target changed after the proposal", async () => {
    const e = await setup();
    const { etag } = await createApp(e.owner);
    e.llm.script = [{ tool_calls: [{ name: "update_app", args: { app: "hello", patch: { name: "Renamed by the agent" } } }] }, { content: "pending" }];
    const { run_id, pending } = await chat(e.owner, "rename hello");
    const id = pending[0]?.id ?? "";

    // Someone edits the App before the approval.
    const edit = await e.owner.call("PATCH", "/api/orgs/acme/apps/hello", { name: "Renamed by a person" }, { "if-match": etag });
    expect(edit.status, await edit.clone().text()).toBe(200);

    const before = await diffOf(e.owner, id);
    expect(before.stale).toBe(true);
    expect(before.changes).toEqual([{ path: "name", before: "Renamed by a person", after: "Renamed by the agent" }]);

    const res = await e.owner.call("POST", `${ORG}/actions/${id}/approve`);
    expect(res.status).toBe(409);
    expect((await errOf(res)).code).toBe("stale_base");
    expect((await get<{ name: string }>(e.owner, "/api/orgs/acme/apps/hello")).name).toBe("Renamed by a person");
    expect((await eventsOf(e.owner, run_id)).items.at(-1)).toMatchObject({ kind: "execution", status: "failed", data: { error: "stale_base" } });
    expect(await runOf(e.owner, run_id)).toMatchObject({ status: "finished", outcome: "failed" });
  });

  it("is org-scoped: another org's run is not found and a non-admin cannot read", async () => {
    const e = await setup();
    const { run_id } = await chat(e.owner, "hello");
    const member = await e.w.user("m@example.com", "member");
    for (const p of ["runs", `runs/${run_id}`, `runs/${run_id}/events`]) expect((await member.call("GET", `${ORG}/${p}`)).status).toBe(403);

    // An owner of another org asks their own org for this run.
    const other = await e.w.addOrg("other");
    const uid = await addUser(e.w.app, "other-owner@example.com");
    await e.w.app.deps.storage.db.run("INSERT INTO members (org_id, user_id, role, created_at) VALUES (?, ?, 'owner', 0)", [other.id, uid]);
    const stranger = await signIn(e.w.app, "other-owner@example.com");
    expect((await stranger.call("GET", `/api/orgs/other/agent/runs/${run_id}`)).status).toBe(404);
    expect((await stranger.call("GET", `/api/orgs/other/agent/runs/${run_id}/events`)).status).toBe(404);
    expect(await get<{ items: unknown[]; next_cursor: string | null }>(stranger, "/api/orgs/other/agent/runs")).toEqual({ items: [], next_cursor: null });
  });

  it("leaves a run waiting, with nothing run, when the proposer lost the right to approve", async () => {
    const e = await setup();
    const admin = await e.w.user("agent-admin@example.com", "admin");
    e.llm.script = [{ tool_calls: [{ name: "create_project", args: { slug: "later" } }] }, { content: "ok" }];
    const { run_id, pending } = await chat(admin, "make project later");
    await e.w.app.deps.storage.db.run("UPDATE members SET role = 'member' WHERE org_id = ? AND user_id IN (SELECT id FROM users WHERE email = ?)", [
      e.w.org.id,
      "agent-admin@example.com",
    ]);
    expect((await admin.call("POST", `${ORG}/actions/${pending[0]?.id}/approve`)).status).toBe(403);
    // The run stays open for whoever regains the right; the timeline shows no execution.
    expect(await runOf(e.owner, run_id)).toMatchObject({ status: "waiting", outcome: null, counts: { pending: 1 } });
    expect((await eventsOf(e.owner, run_id)).items.some((x) => x.kind === "execution")).toBe(false);
    expect((await e.owner.call("GET", "/api/orgs/acme/projects/later")).status).toBe(404);
  });

  it("keeps secrets and the system prompt out of the record, and shows a proposed secret only to its owner", async () => {
    const e = await setup();
    await createApp(e.owner);
    e.llm.script = [{ tool_calls: [{ name: "set_env_vars", args: { app: "hello", set: { API_TOKEN: "hunter2-value" } } }] }, { content: "pending" }];
    const { run_id, pending } = await chat(e.owner, "set the token");
    const id = pending[0]?.id ?? "";
    const ev = (await eventsOf(e.owner, run_id)).items;
    expect(ev.find((x) => x.kind === "proposed")?.data).toEqual({ args: { app: "hello", set: { API_TOKEN: "***" } } });

    const stored = JSON.stringify(await e.w.app.deps.storage.db.all("SELECT summary, data FROM agent_events"));
    for (const text of [stored, JSON.stringify(ev), JSON.stringify(await runOf(e.owner, run_id))]) {
      expect(text).not.toContain("hunter2-value");
      expect(text).not.toContain("assistant of a hosting console");
    }

    // The proposer reads the value they are about to store.
    expect((await diffOf(e.owner, id)).changes).toEqual([{ path: "API_TOKEN", before: "not set", after: "hunter2-value", secret: true }]);

    // Another admin reads what the run did: not what was said, and not the value.
    const admin = await e.w.user("a2@example.com", "admin");
    const theirs = await eventsOf(admin, run_id);
    expect(theirs.items.filter((x) => x.kind === "intent" || x.kind === "message").map((x) => [x.summary, x.data])).toEqual([
      ["", {}],
      ["", {}],
    ]);
    expect(theirs.items.find((x) => x.kind === "proposed")).toMatchObject({ summary: "Env of hello: set API_TOKEN; unset -" });
    expect((await runOf(admin, run_id)).message).toBe("");
    expect((await diffOf(admin, id)).changes).toEqual([{ path: "API_TOKEN", before: "not set", after: "***", secret: true }]);
    expect(JSON.stringify(theirs)).not.toContain("hunter2-value");
  });

  it("closes a turn and an action a crash left running as interrupted", async () => {
    const e = await setup();
    e.llm.script = [{ tool_calls: [{ name: "create_project", args: { slug: "later" } }] }, { content: "ok" }];
    const { run_id, pending } = await chat(e.owner, "make project later");
    const db = e.w.app.deps.storage.db;
    // The console claimed the approval and stopped before the action, or the turn, could end.
    await db.run("UPDATE agent_actions SET status = 'running', decided_at = ? WHERE id = ?", [e.w.app.deps.now(), pending[0]?.id ?? ""]);
    await db.run("UPDATE agent_runs SET chat_done = 0, status = 'running', outcome = NULL WHERE id = ?", [run_id]);

    // Ten minutes is still inside a real turn.
    e.w.app.tick(9 * 60_000);
    expect(await runOf(e.owner, run_id)).toMatchObject({ status: "running", outcome: null });

    e.w.app.tick(2 * 60_000);
    const ev = (await eventsOf(e.owner, run_id)).items;
    expect(ev.slice(-2).map((x) => `${x.kind}:${x.status}`)).toEqual(["execution:interrupted", "error:interrupted"]);
    expect(await runOf(e.owner, run_id)).toMatchObject({ status: "finished", outcome: "interrupted", error: "interrupted" });
    expect((await e.owner.call("GET", "/api/orgs/acme/projects/later")).status).toBe(404);
  });

  it("ends a turn that cannot reach the model with a stable code", async () => {
    const e = await setup();
    e.llm.refuse = true;
    const res = await e.owner.call("POST", `${ORG}/chat`, { message: "hello" });
    expect(res.status).toBe(502);
    const run_id = (await e.w.app.deps.storage.db.first<{ id: string }>("SELECT id FROM agent_runs"))?.id ?? "";
    expect(await runOf(e.owner, run_id)).toMatchObject({ status: "finished", outcome: "failed", error: "agent_unreachable" });
    expect(steps((await eventsOf(e.owner, run_id)).items)).toEqual(["intent:ok", "error:failed"]);
  });

  it("pages runs by their own position and validates the paging parameters", async () => {
    const e = await setup();
    await chat(e.owner, "one");
    await chat(e.owner, "two");
    const first = await get<{ items: Run[]; next_cursor: string | null }>(e.owner, `${ORG}/runs?limit=1`);
    expect(first.items).toHaveLength(1);
    expect(first.next_cursor).not.toBeNull();
    const second = await get<{ items: Run[]; next_cursor: string | null }>(e.owner, `${ORG}/runs?limit=1&cursor=${encodeURIComponent(first.next_cursor ?? "")}`);
    expect(second.items).toHaveLength(1);
    expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
    expect(second.next_cursor).toBeNull();

    for (const q of ["?limit=0", "?limit=101", "?cursor=nonsense", "?status=maybe"]) {
      const res = await e.owner.call("GET", `${ORG}/runs${q}`);
      expect(res.status, q).toBe(422);
    }
    expect((await e.owner.call("GET", `${ORG}/runs/${first.items[0]?.id}/events?after=-1`)).status).toBe(422);
    expect((await e.owner.call("GET", `${ORG}/runs/agr_missing`)).status).toBe(404);
  });

  it("exports a run's events as a file, audited, with the same redaction as the page", async () => {
    const e = await setup();
    const { run_id } = await chat(e.owner, "export me");
    const csv = await e.owner.call("GET", `${ORG}/runs/${run_id}/events?format=csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers.get("content-disposition")).toContain("attachment;");
    const lines = (await csv.text()).split("\r\n");
    expect(lines[0]).toBe("seq,ts,kind,status,actor_type,actor_id,actor_name,tool,action_id,resource,version,summary,data");
    expect(lines.slice(1, 3).map((l) => l.split(",").slice(0, 7).join(","))).toEqual([`1,${new Date(e.w.app.deps.now()).toISOString()},intent,ok,human,usr_ownerexamplecom,owner`, expect.stringMatching(/,message,ok,agent,agent,$/)]);

    const ndjson = await (await e.owner.call("GET", `${ORG}/runs/${run_id}/events?format=ndjson`)).text();
    expect(ndjson.trim().split("\n").map((l) => (JSON.parse(l) as { seq: number; kind: string }).kind)).toEqual(["intent", "message"]);
    expect((await e.owner.call("GET", `${ORG}/runs/${run_id}/events?format=txt`)).status).toBe(422);

    const log = await e.w.app.deps.storage.db.all<{ data: string }>("SELECT data FROM audit WHERE action = 'agent.events.export'");
    expect(log.map((r) => JSON.parse(r.data))).toEqual([
      { format: "csv", rows: 2 },
      { format: "ndjson", rows: 2 },
    ]);
  });
});
