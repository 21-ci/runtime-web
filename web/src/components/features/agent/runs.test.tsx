import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { afterEach, describe, expect, it } from "vitest";

import { createQueryClient } from "@/lib/query";
import type { AgentEvent, AgentRun } from "@/lib/agent-api";
import { server } from "@/test/msw";

import { ApprovalCard } from "./approval-card";
import { phasesOf, pendingProposals } from "./run-labels";
import { RunBrowser } from "./run-browser";

const T = 1_700_000_000_000;
const RUNS = "/api/orgs/acme/agent/runs";
const run = (over: Partial<AgentRun> = {}): AgentRun => ({
  id: "agr_1", conversation_id: "agc_1", user: { id: "usr_1", name: "Ada" }, message: "make app", subject: "Create app made", model: "m",
  status: "waiting", outcome: null, error: null, counts: { pending: 1, applied: 0, failed: 0, rejected: 0 }, deploy: null,
  last_event_seq: 2, created_at: T, updated_at: T, finished_at: null, ...over,
});
const event = (seq: number, kind: AgentEvent["kind"], over: Partial<AgentEvent> = {}): AgentEvent => ({
  id: `agr_1:${seq}`, run_id: "agr_1", seq, ts: T, actor: { type: "agent", id: "agent" }, kind, status: "ok", tool: null,
  action_id: null, resource: null, version: null, summary: kind, data: {}, ...over,
});
const proposed = event(2, "proposed", { status: "pending", tool: "update_app", action_id: "agt_1", summary: "Update app hello: name", resource: { type: "app", id: "hello" }, data: { args: { app: "hello", patch: { name: "New" } } } });

function mount(ui: React.ReactElement) {
  const client = createQueryClient();
  client.setDefaultOptions({ queries: { retry: false }, mutations: { retry: false } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}
const runsHandler = (r: AgentRun, events: AgentEvent[]) => {
  server.use(http.get(RUNS, () => HttpResponse.json({ items: [r], next_cursor: null })));
  server.use(http.get(`${RUNS}/agr_1`, () => HttpResponse.json(r)));
  server.use(http.get(`${RUNS}/agr_1/events`, ({ request }) => HttpResponse.json({ items: events.filter((e) => e.seq > Number(new URL(request.url).searchParams.get("after"))), next_after: null })));
};
afterEach(cleanup);

describe("run phases", () => {
  it("marks a step only from events received", () => {
    const states = (events: AgentEvent[], r = run()) => Object.fromEntries(phasesOf(r, events).map((p) => [p.phase, p.state]));
    expect(states([event(1, "intent"), proposed])).toEqual({ intent: "done", proposal: "done", approval: "active", execution: "skipped", build: "absent", activation: "absent", health: "absent" });
    expect(states([event(1, "intent"), event(2, "tool")], run({ status: "finished", outcome: "answered", counts: { pending: 0, applied: 0, failed: 0, rejected: 0 } }))).toMatchObject({ proposal: "skipped", approval: "skipped", health: "absent" });
    expect(states([event(1, "intent"), event(2, "build", { status: "failed" })], run({ deploy: { app: "made", version: 1, build: "failed", live: false, health: null, done: true } }))).toMatchObject({ build: "failed", activation: "absent" });
  });
  it("finds the proposals that still need a decision", () => {
    const decided = event(3, "decision", { action_id: "agt_1" });
    expect(pendingProposals([proposed])).toEqual([proposed]);
    expect(pendingProposals([proposed, decided])).toEqual([]);
  });
});

describe("RunBrowser", () => {
  it("shows the run, its received steps and an approval card for its own pending proposal", async () => {
    runsHandler(run(), [event(1, "intent", { actor: { type: "human", id: "usr_1", name: "Ada" }, summary: "make app" }), proposed]);
    server.use(http.get("/api/orgs/acme/agent/actions/agt_1/diff", () => HttpResponse.json({ action_id: "agt_1", tool: "update_app", status: "pending", summary: "", stale: false, base: { key: "app:hello:revision", digest: "a" }, current: { key: "app:hello:revision", digest: "a" }, changes: [{ path: "name", before: "Hello", after: "New" }] })));
    server.use(http.post("/api/orgs/acme/agent/actions/agt_1/approve", () => HttpResponse.json({ status: "done" })));
    mount(<RunBrowser org="acme" viewerId="usr_1" initialRunId="agr_1" />);
    expect(await screen.findByText("Create app made")).toBeInTheDocument();
    expect(await screen.findByText("Your approval is needed.")).toBeInTheDocument();
    expect(await screen.findByText("Runs as you, with your access.")).toBeInTheDocument();
    expect(await screen.findByText("Changes the app's settings at once.")).toBeInTheDocument();
    expect(await screen.findByText("New")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument());
    // The read-only lookup appears only in Details mode.
    expect(screen.queryByText("make app")).toBeInTheDocument();
  });

  it("lets another admin watch without approval controls", async () => {
    runsHandler(run({ user: { id: "usr_2", name: "Grace" }, message: "" }), [event(1, "intent", { actor: { type: "human", id: "usr_2", name: "Grace" }, summary: "" }), proposed]);
    mount(<RunBrowser org="acme" viewerId="usr_1" initialRunId="agr_1" />);
    expect(await screen.findByText("Only the person who asked can approve this.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
    expect(screen.queryByText("make app")).not.toBeInTheDocument();
  });

  it("orders late events by their sequence and keeps them on reload-free reads", async () => {
    const events = [event(3, "decision", { status: "ok", action_id: "agt_1", actor: { type: "human", id: "usr_1", name: "Ada" } }), event(1, "intent", { actor: { type: "human", id: "usr_1", name: "Ada" }, summary: "make app" }), proposed];
    runsHandler(run(), events);
    mount(<RunBrowser org="acme" viewerId="usr_1" initialRunId="agr_1" />);
    expect(await screen.findByText("Your approval is needed.")).toBeInTheDocument();
    await userEvent.click(screen.getByText("Details"));
    const history = await waitFor(() => {
      const lists = screen.getAllByRole("list").filter((l) => /make app/.test(l.textContent ?? ""));
      expect(lists.length).toBeGreaterThan(0);
      return lists.at(-1)!;
    });
    const text = history.textContent ?? "";
    expect(text.indexOf("make app")).toBeLessThan(text.indexOf("Update app hello: name"));
    expect(text.indexOf("Update app hello: name")).toBeLessThan(text.indexOf("decision"));
  });
});

describe("ApprovalCard", () => {
  const diff = (body: object) => server.use(http.get("/api/orgs/acme/agent/actions/agt_1/diff", () => HttpResponse.json({ action_id: "agt_1", tool: "set_env_vars", status: "pending", summary: "", stale: false, base: null, current: null, changes: [], ...body })));
  it("blocks approval when the target moved, and says so", async () => {
    diff({ stale: true, base: { key: "app:hello:env-keys", digest: "a" }, current: { key: "app:hello:env-keys", digest: "b" } });
    mount(<ApprovalCard org="acme" actionId="agt_1" tool="set_env_vars" summary="Env of hello" onResolved={() => {}} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("The app changed since this was proposed. Approving will not run it.");
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  });
  it("keeps Approve disabled when the preview failed, and re-enables it after a successful retry", async () => {
    server.use(http.get("/api/orgs/acme/agent/actions/agt_1/diff", () => HttpResponse.json({ error: { code: "boom", message: "x" } }, { status: 500 })));
    mount(<ApprovalCard org="acme" actionId="agt_1" tool="set_env_vars" summary="Env of hello" onResolved={() => {}} />);
    expect(await screen.findByText("Could not load the change.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Reject" })).toBeEnabled();
    diff({ changes: [] });
    await userEvent.click(screen.getByRole("button", { name: "Retry preview" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled());
  });
  it("masks a proposed secret until it is revealed", async () => {
    diff({ changes: [{ path: "API_TOKEN", before: "not set", after: "hunter2", secret: true }] });
    mount(<ApprovalCard org="acme" actionId="agt_1" tool="set_env_vars" summary="Env of hello" onResolved={() => {}} />);
    expect(await screen.findByText("••••••••")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /show value/i }));
    expect(screen.getByText("hunter2")).toBeInTheDocument();
  });
  it("reports an already-decided action instead of a generic error", async () => {
    diff({ changes: [] });
    server.use(http.post("/api/orgs/acme/agent/actions/agt_1/approve", () => HttpResponse.json({ error: { code: "action_decided", message: "decided" } }, { status: 409 })));
    mount(<ApprovalCard org="acme" actionId="agt_1" tool="set_env_vars" summary="Env of hello" onResolved={() => {}} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Approve" })).not.toBeDisabled());
    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Already decided.");
  });
});
