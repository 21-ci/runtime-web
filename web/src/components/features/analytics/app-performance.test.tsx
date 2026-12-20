import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "@/test/msw";
import { AppPerformance } from "./app-performance";

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><AppPerformance org="my-org" app="my-app" /></QueryClientProvider>);
}
describe("app performance", () => {
  it("reads the authenticated app scope and never displays cluster pressure", async () => {
    server.use(
      http.get("/api/orgs/my-org/apps/my-app/performance", () => HttpResponse.json({ pressure: "private-cluster-pressure", services: [{ service_id: "app-owned", ready: 0, target: 2, queued: 3, running: 0, reason: "Warming" }], history: [{ at_ms: 1700000000000, reason: "Replica started" }] })),
    );
    mount();
    expect(await screen.findByText("Warming")).toBeVisible();
    expect(screen.getByText("0 / 2")).toBeVisible();
    await userEvent.click(screen.getByText("Activity (1)"));
    expect(screen.getByText("Replica started")).toBeVisible();
    expect(screen.queryByText("private-cluster-pressure")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Inspect migrations" })).not.toBeInTheDocument();
  });
  it("shows an inline error with retry when app access is denied", async () => {
    server.use(http.get("/api/orgs/my-org/apps/my-app/performance", () => HttpResponse.json({ error: { code: "denied", message: "Denied" } }, { status: 403 })));
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("Denied");
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
  });
});
