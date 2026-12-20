import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "@/test/msw";
import { IngressPanel } from "./ingress-panel";
import { ClusterPerformance } from "./cluster-performance";

function mount(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}
const view = { generation: 3, targets: [{ name: "edge", applied_generation: 2, phase: "pending", error: "Waiting for reload" }], instances: [{ node_id: "node-a", address: "192.0.2.1", enabled: false }], history: [{ at_ms: 1700000000000, reason: "Node configured" }] };

describe("ingress operations", () => {
  it("only enables configured nodes and refreshes stale generations without retrying the write", async () => {
    let generation = 3;
    const writes: unknown[] = [];
    server.use(
      http.get("/api/admin/cluster/ingress", () => HttpResponse.json({ ...view, generation })),
      http.put("/api/admin/cluster/ingress", async ({ request }) => {
        writes.push(await request.json());
        if (writes.length === 1) {
          generation = 4;
          return HttpResponse.json({ error: { code: "stale", message: "Stale generation" } }, { status: 409 });
        }
        return HttpResponse.json({ ...view, generation: 5, instances: [{ ...view.instances[0], enabled: true }] });
      }),
    );
    const user = userEvent.setup();
    mount(<IngressPanel />);
    await user.click(await screen.findByRole("button", { name: "Add instance" }));
    await user.click(screen.getByRole("combobox", { name: "Configured node" }));
    await user.click(screen.getByRole("option", { name: /node-a/ }));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Enable instance" }));
    expect(await screen.findByText(/Configuration changed/)).toBeVisible();
    await waitFor(() => expect(screen.getByText("Generation 4")).toBeVisible());
    expect(writes).toEqual([{ node_id: "node-a", enabled: true, generation: 3 }]);
    await user.click(screen.getByRole("button", { name: "Enable instance" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toEqual({ node_id: "node-a", enabled: true, generation: 4 });
    expect(await screen.findByText("Generation 5")).toBeVisible();
  });

  it.each([400, 403, 503])("preserves a rejected enable (%s) without optimistic success", async (status) => {
    let writes = 0;
    server.use(
      http.get("/api/admin/cluster/ingress", () => HttpResponse.json(view)),
      http.put("/api/admin/cluster/ingress", () => {
        writes++;
        return HttpResponse.json({ error: { code: "denied", message: "Enable rejected" } }, { status });
      }),
    );
    const user = userEvent.setup();
    mount(<IngressPanel />);
    await user.click(await screen.findByRole("button", { name: "Add instance" }));
    await user.click(screen.getByRole("combobox", { name: "Configured node" }));
    await user.click(screen.getByRole("option", { name: /node-a/ }));
    await user.click(screen.getByRole("button", { name: "Enable instance" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enable rejected");
    expect(screen.getByRole("dialog")).toBeVisible();
    expect(screen.getByText("Disabled")).toBeVisible();
    expect(screen.getByText("Generation 3")).toBeVisible();
    expect(writes).toBe(1);
    if (status !== 400) expect(screen.getByRole("button", { name: "Enable instance" })).toBeDisabled();
  });

  it("keeps disabled integrations explicit and retryable", async () => {
    server.use(http.get("/api/admin/cluster/ingress", () => HttpResponse.json({ error: { code: "disabled", message: "Ingress disabled" } }, { status: 503 })));
    mount(<IngressPanel />);
    expect(await screen.findByRole("alert")).toHaveTextContent("not configured");
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Add instance" })).not.toBeInTheDocument();
  });

  it("shows pressure, readiness and a migration drilldown scoped to the selected app", async () => {
    server.use(
      http.get("/api/admin/cluster/performance", () => HttpResponse.json({ pressure: "high", services: [{ service_id: "app-1", ready: 1, target: 2, queued: 4, running: 3, reason: "Warming replica" }], history: [{ at_ms: 1700000000000, reason: "Pressure increased" }] })),
      http.get("/api/admin/cluster/placements", () => HttpResponse.json({ items: [] })),
      http.get("/api/admin/cluster/nodes", () => HttpResponse.json([])),
      http.get("/api/admin/services/app-1/cluster/migrations", () => HttpResponse.json({ items: [] })),
    );
    mount(<ClusterPerformance />);
    expect(await screen.findByText("Warming replica")).toBeVisible();
    expect(screen.getByText("high")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Inspect migrations" }));
    expect(await screen.findByText("No migrations yet.")).toBeVisible();
  });
});
