import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";

import { server } from "@/test/msw";
import { ClusterSection } from "./cluster-section";

// Wire shapes follow runtime/crates/rt-types/src/cluster.rs (ClusterView, NodeView, ClusterSettings, ClusterEvent).
type Settings = {
  expose_heartbeat: boolean;
  heartbeat_ms: number;
  election_timeout_ms: number;
  auto_failover: boolean;
  auto_failback: boolean;
};

const defaultSettings: Settings = {
  expose_heartbeat: false,
  heartbeat_ms: 500,
  election_timeout_ms: 4000,
  auto_failover: true,
  auto_failback: false,
};

interface ClusterViewFixture {
  mode: "single" | "cluster";
  cluster_id: string | null;
  name: string | null;
  node_id: string;
  leader_id: string | null;
  term: number;
  epoch: number;
  has_quorum: boolean;
  voters: number;
  warning: string | null;
  protocol_version: number;
  settings: Settings;
}
function single(): ClusterViewFixture {
  return {
    mode: "single",
    cluster_id: null,
    name: null,
    node_id: "node-a",
    leader_id: null,
    term: 0,
    epoch: 0,
    has_quorum: false,
    voters: 0,
    warning: null,
    protocol_version: 1,
    settings: defaultSettings,
  };
}

function clusterView(over: Partial<ClusterViewFixture> = {}): ClusterViewFixture {
  return {
    ...single(),
    mode: "cluster",
    cluster_id: "cl_1",
    name: "prod",
    leader_id: "node-a",
    term: 7,
    epoch: 3,
    has_quorum: true,
    voters: 3,
    ...over,
  };
}

function node(over: Record<string, unknown> = {}) {
  return {
    id: "node-a",
    name: "alpha",
    advertise_addr: "10.0.0.1:7946",
    region: "eu",
    zone: null,
    role: "voter",
    state: "up",
    priority: 50,
    weight: 100,
    is_leader: true,
    version: "1.0.0",
    protocol_version: 1,
    last_heartbeat_ms: null,
    rtt_ms: null,
    repl_lag_secs: 0,
    cpu_pct: 12,
    mem_pct: 34,
    ...over,
  };
}

const nodeA = node();
const nodeB = node({
  id: "node-b",
  name: "bravo",
  advertise_addr: "10.0.0.2:7946",
  is_leader: false,
  priority: 60,
  repl_lag_secs: 0.4,
});

function flushAsync() {
  return new Promise<void>((resolve) => setTimeout(resolve, 50));
}

function wrap() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ClusterSection />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ClusterSection: single mode", () => {
  it("shows the create and join cards and no nodes table", async () => {
    server.use(http.get("/api/admin/cluster", () => HttpResponse.json(single())));
    wrap();
    expect(await screen.findByRole("heading", { name: "Create cluster" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Join cluster" })).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("rejects a join address that carries a scheme, and sends nothing", async () => {
    let posted = false;
    server.use(
      http.get("/api/admin/cluster", () => HttpResponse.json(single())),
      http.post("/api/admin/cluster/join", () => {
        posted = true;
        return HttpResponse.json(clusterView(), { status: 202 });
      }),
    );
    wrap();
    const card = (await screen.findByRole("heading", { name: "Join cluster" })).closest("form") ?? document.body;
    const form = within(card as HTMLElement);
    await userEvent.type(form.getByLabelText(/^token/i), "rtc1.abc");
    await userEvent.type(form.getByLabelText(/^address/i), "http://10.0.0.5:7946");
    await userEvent.type(form.getByLabelText(/advertise/i), "10.0.0.9:7946");
    await userEvent.click(form.getByRole("button", { name: "Join cluster" }));
    expect(await form.findByRole("alert")).toHaveTextContent(/address/i);
    await flushAsync();
    expect(posted).toBe(false);
  });

  it("accepts an IP or a domain address and submits token, address and advertise address", async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.get("/api/admin/cluster", () => HttpResponse.json(single())),
      http.post("/api/admin/cluster/join", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(clusterView({ mode: "cluster" }), { status: 202 });
      }),
    );
    wrap();
    const card = (await screen.findByRole("heading", { name: "Join cluster" })).closest("form") ?? document.body;
    const form = within(card as HTMLElement);
    await userEvent.type(form.getByLabelText(/^token/i), "rtc1.abc");
    await userEvent.type(form.getByLabelText(/^address/i), "node.example.com:7000");
    await userEvent.type(form.getByLabelText(/advertise/i), "10.0.0.9:7946");
    await userEvent.click(form.getByRole("button", { name: "Join cluster" }));
    await waitFor(() => expect(body).not.toBeNull());
    expect(body).toMatchObject({
      token: "rtc1.abc",
      address: "node.example.com:7000",
      advertise_addr: "10.0.0.9:7946",
    });
  });

  it("omits the join address when it is left blank", async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.get("/api/admin/cluster", () => HttpResponse.json(single())),
      http.post("/api/admin/cluster/join", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(clusterView(), { status: 202 });
      }),
    );
    wrap();
    const card = (await screen.findByRole("heading", { name: "Join cluster" })).closest("form") ?? document.body;
    const form = within(card as HTMLElement);
    await userEvent.type(form.getByLabelText(/^token/i), "rtc1.abc");
    await userEvent.type(form.getByLabelText(/advertise/i), "10.0.0.9:7946");
    await userEvent.click(form.getByRole("button", { name: "Join cluster" }));
    await waitFor(() => expect(body).not.toBeNull());
    expect(body).not.toHaveProperty("address", "");
    expect((body as { address?: string } | null)?.address ?? null).toBeNull();
  });
});

describe("ClusterSection: cluster mode", () => {
  it("marks the leader in the nodes table and shows the warning banner for two voters", async () => {
    server.use(
      http.get("/api/admin/cluster", () =>
        HttpResponse.json(
          clusterView({
            voters: 2,
            warning: "Two voters without a witness: automatic failover is disabled.",
          }),
        ),
      ),
      http.get("/api/admin/cluster/nodes", () => HttpResponse.json([nodeA, nodeB])),
      http.get("/api/admin/cluster/events", () => HttpResponse.json([])),
    );
    wrap();
    expect(await screen.findByText(/automatic failover is disabled/i)).toBeInTheDocument();
    const rowA = (await within(await screen.findByRole("table")).findByText("alpha")).closest("tr") as HTMLElement;
    const rowB = within(await screen.findByRole("table")).getByText("bravo").closest("tr") as HTMLElement;
    expect(within(rowA).getByLabelText("Leader")).toBeInTheDocument();
    expect(within(rowB).queryByLabelText("Leader")).not.toBeInTheDocument();
  });

  it("shows no warning banner for a cluster with a witness", async () => {
    server.use(
      http.get("/api/admin/cluster", () => HttpResponse.json(clusterView({ voters: 3, warning: null }))),
      http.get("/api/admin/cluster/nodes", () => HttpResponse.json([nodeA, nodeB])),
      http.get("/api/admin/cluster/events", () => HttpResponse.json([])),
    );
    wrap();
    await within(await screen.findByRole("table")).findByText("alpha");
    expect(screen.queryByText(/automatic failover is disabled/i)).not.toBeInTheDocument();
  });

  it("saves an edited priority with a PUT to the node", async () => {
    let body: Record<string, unknown> | null = null;
    let path = "";
    server.use(
      http.get("/api/admin/cluster", () => HttpResponse.json(clusterView())),
      http.get("/api/admin/cluster/nodes", () => HttpResponse.json([nodeA, nodeB])),
      http.get("/api/admin/cluster/events", () => HttpResponse.json([])),
      http.put("/api/admin/cluster/nodes/:id", async ({ request, params }) => {
        path = String(params.id);
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ ...nodeB, priority: 90 });
      }),
    );
    wrap();
    const rowB = (await within(await screen.findByRole("table")).findByText("bravo")).closest("tr") as HTMLElement;
    const priority = within(rowB).getByLabelText("Priority");
    await userEvent.clear(priority);
    await userEvent.type(priority, "90");
    await userEvent.click(within(rowB).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(body).not.toBeNull());
    expect(path).toBe("node-b");
    expect(body).toEqual({ priority: 90 });
  });

  it("rejects a priority above 100 without sending a request", async () => {
    let sent = false;
    server.use(
      http.get("/api/admin/cluster", () => HttpResponse.json(clusterView())),
      http.get("/api/admin/cluster/nodes", () => HttpResponse.json([nodeA, nodeB])),
      http.get("/api/admin/cluster/events", () => HttpResponse.json([])),
      http.put("/api/admin/cluster/nodes/:id", () => {
        sent = true;
        return HttpResponse.json(nodeB);
      }),
    );
    wrap();
    const rowB = (await within(await screen.findByRole("table")).findByText("bravo")).closest("tr") as HTMLElement;
    const priority = within(rowB).getByLabelText("Priority");
    await userEvent.clear(priority);
    await userEvent.type(priority, "101");
    await userEvent.click(within(rowB).getByRole("button", { name: "Save" }));
    expect(await within(rowB).findByText(/0.*100/)).toBeInTheDocument();
    await flushAsync();
    expect(sent).toBe(false);
  });

  it("turns expose heartbeat on with a PUT to settings and then shows the public heartbeat URL", async () => {
    let body: Record<string, unknown> | null = null;
    let exposed = false;
    server.use(
      http.get("/api/admin/cluster", () =>
        HttpResponse.json(clusterView({ settings: { ...defaultSettings, expose_heartbeat: exposed } })),
      ),
      http.get("/api/admin/cluster/nodes", () => HttpResponse.json([nodeA, nodeB])),
      http.get("/api/admin/cluster/events", () => HttpResponse.json([])),
      http.put("/api/admin/cluster/settings", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        exposed = true;
        return HttpResponse.json({ ...defaultSettings, expose_heartbeat: true });
      }),
    );
    wrap();
    const toggle = await screen.findByRole("switch", { name: /expose heartbeat/i });
    expect(toggle).not.toBeChecked();
    expect(screen.queryByText(/\/v1\/cluster\/heartbeat/)).not.toBeInTheDocument();
    await userEvent.click(toggle);
    await waitFor(() => expect(body).not.toBeNull());
    expect(body).toEqual({ expose_heartbeat: true });
    expect(await screen.findByText(/\/v1\/cluster\/heartbeat/)).toBeInTheDocument();
  });

  it("requires the exact typed PROMOTE confirmation before a forced promote is sent", async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.get("/api/admin/cluster", () => HttpResponse.json(clusterView())),
      http.get("/api/admin/cluster/nodes", () => HttpResponse.json([nodeA, nodeB])),
      http.get("/api/admin/cluster/events", () => HttpResponse.json([])),
      http.post("/api/admin/cluster/promote", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(clusterView({ leader_id: "node-b" }));
      }),
    );
    wrap();
    const rowB = (await within(await screen.findByRole("table")).findByText("bravo")).closest("tr") as HTMLElement;
    await userEvent.click(within(rowB).getByRole("button", { name: "Force promote" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: /^promote$/i });
    expect(confirm).toBeDisabled();
    const input = within(dialog).getByLabelText(/type promote node-b to confirm/i);
    await userEvent.type(input, "promote node-b");
    expect(confirm).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, "PROMOTE node-x");
    expect(confirm).toBeDisabled();
    await userEvent.clear(input);
    await userEvent.type(input, "PROMOTE node-b");
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    await waitFor(() => expect(body).not.toBeNull());
    expect(body).toEqual({ node_id: "node-b", confirm: "PROMOTE node-b" });
  });

  it("shows the new token with a copy button and a join command in the add-node dialog", async () => {
    const token = "rtc1.TESTTOKENVALUE";
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    let body: Record<string, unknown> | null = null;
    server.use(
      http.get("/api/admin/cluster", () => HttpResponse.json(clusterView())),
      http.get("/api/admin/cluster/nodes", () => HttpResponse.json([nodeA, nodeB])),
      http.get("/api/admin/cluster/events", () => HttpResponse.json([])),
      http.post("/api/admin/cluster/join-tokens", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ token, expires_at: 1_900_000_000 });
      }),
    );
    wrap();
    await userEvent.click(await screen.findByRole("button", { name: "Add node" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.selectOptions(within(dialog).getByLabelText(/role/i), "witness");
    await userEvent.click(within(dialog).getByRole("button", { name: /issue token/i }));
    await waitFor(() => expect(body).not.toBeNull());
    expect(body).toEqual({ role: "witness", ttl_secs: 900 });
    expect(await within(dialog).findByText(new RegExp(`rt cluster join ${token}`))).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: /copy/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(token));
  });

  it("shows the events list from the events endpoint", async () => {
    server.use(
      http.get("/api/admin/cluster", () => HttpResponse.json(clusterView())),
      http.get("/api/admin/cluster/nodes", () => HttpResponse.json([nodeA, nodeB])),
      http.get("/api/admin/cluster/events", () =>
        HttpResponse.json([
          { at_ms: 1_700_000_000_000, kind: "promote.forced", node_id: "node-b", detail: {} },
        ]),
      ),
    );
    wrap();
    expect(await screen.findByText("promote.forced")).toBeInTheDocument();
  });
});
