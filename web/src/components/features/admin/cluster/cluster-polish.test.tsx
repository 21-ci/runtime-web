import { render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { expect, it } from "vitest";
import { server } from "@/test/msw";
import { ClusterSection } from "./cluster-section";

it("shows named leader, connected node, fractional percentages and stacked node cards", async () => {
  server.use(
    http.get("/api/admin/cluster", () => HttpResponse.json({ mode: "cluster", name: "prod", node_id: "a", leader_id: "a", term: 1, voters: 1, has_quorum: true, settings: { heartbeat_ms: 500, election_timeout_ms: 4000 } })),
    http.get("/api/admin/cluster/nodes", () => HttpResponse.json([{ id: "a", name: "alpha", advertise_addr: "10.0.0.1:7946", priority: 50, weight: 100, role: "voter", state: "up", is_leader: true, repl_lag_secs: 0.1, cpu_pct: 0.2, mem_pct: 34 }])),
    http.get("/api/admin/cluster/events", () => HttpResponse.json([{ at_ms: 1, kind: "leader.changed", node_id: null, detail: {} }, { at_ms: 2, kind: "leader.changed", node_id: "a", detail: {} }])),
  );
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ClusterSection /></QueryClientProvider>);
  expect((await screen.findAllByText("<1% / 34%"))[0]).toBeInTheDocument();
  expect(screen.getAllByText("This node")[0]).toBeInTheDocument();
  const leader = screen.getByText("Leader", { selector: "dt" }).parentElement!;
  expect(within(leader).getByText("alpha")).toBeInTheDocument();
  expect(within(leader).queryByText("a")).not.toBeInTheDocument();
  expect(screen.getByRole("list", { name: "Nodes" })).toBeInTheDocument();
  const card = screen.getByRole("listitem", { name: "alpha" });
  expect(within(card).getByText("Up")).toBeInTheDocument();
  expect(within(card).getByRole("button", { name: "Drain" })).toBeInTheDocument();
  expect(await screen.findByText("–", { selector: "li span:last-child" })).toBeInTheDocument();
});
