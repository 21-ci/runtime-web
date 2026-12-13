import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { server } from "@/test/msw";
import { MigrateDialog, MigrationProgress } from "./migrate-dialog";
import { PlacementBadges } from "./placement-badges";
import { PlacementCard } from "./placement-card";
import { Topology } from "./topology";
import type { NodeView } from "./use-cluster";
import type { MigrationView, ServicePlacement } from "./use-migrations";

const placement: ServicePlacement = { service: "app-1", primary: "a", gen: 1, standbys: [{ node: "b", state: "warm", lag_ms: 3 }, { node: "c", state: "synced", lag_ms: 20 }] };
const nodes = ["a", "b", "w"].map((id) => ({ id, name: id, role: id === "w" ? "witness" : "voter", state: "up" })) as NodeView[];
const migration: MigrationView = { id: "m1", service: "app-1", from: "a", to: "b", state: "copying_data", started_at: 1700000000000, progress: { phase: "CopyingData", bytes_copied: 50, bytes_total: 100, lag_bytes: 10, lag_ms: 2 } };
function mount(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return { ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>), client };
}
describe("app migration", () => {
  it("shows primary, warm and synced badges independently", async () => {
    server.use(http.get("/api/admin/services/:id/cluster/migrations", () => HttpResponse.json({ items: [] })));
    mount(<>{["a", "b", "c"].map((node) => <PlacementBadges key={node} node={node} placements={[placement]} />)}</>);
    expect(screen.getByText("main, running")).toBeVisible();
    expect(screen.getByText("cached, ready to fallback")).toBeVisible();
    expect(screen.getByText("data synced, cold")).toBeVisible();
    expect(screen.getByText("3 ms")).toBeVisible();
  });
  it("shows migrating badge with real copy progress", async () => {
    server.use(http.get("/api/admin/services/:id/cluster/migrations", () => HttpResponse.json({ items: [migration] })));
    mount(<PlacementBadges node="b" placements={[placement]} />);
    expect(await screen.findByText(/Migrating · Copy data/)).toBeVisible();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
  });
  it("requires successful dry run, excludes witnesses, polls and aborts before flip", async () => {
    const requests: unknown[] = [];
    server.use(
      http.post("/api/admin/services/app-1/cluster/migrations", async ({ request }) => {
        const body = await request.json() as { dry_run: boolean };
        requests.push(body);
        return HttpResponse.json(body.dry_run ? { checks: [{ name: "quorum", ok: true, detail: "Healthy" }] } : migration, { status: body.dry_run ? 202 : 201 });
      }),
      http.get("/api/admin/services/app-1/cluster/migrations/m1", () => HttpResponse.json(migration)),
      http.post("/api/admin/services/app-1/cluster/migrations/m1/abort", () => HttpResponse.json({ ...migration, state: "aborted" })),
    );
    const user = userEvent.setup();
    mount(<MigrateDialog placement={placement} nodes={nodes} open onOpenChange={() => {}} />);
    expect(screen.getByRole("button", { name: "Migrate app" })).toBeDisabled();
    await user.click(screen.getByRole("combobox"));
    expect(screen.queryByRole("option", { name: /^w/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: /^b/ }));
    await user.click(screen.getByRole("button", { name: "Run checks" }));
    expect(await screen.findByText("Healthy")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Migrate app" }));
    expect(await screen.findByRole("button", { name: "Abort migration" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Abort migration" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Abort migration" })).not.toBeInTheDocument());
    expect(requests).toEqual([{ to: "b", dry_run: true }, { to: "b", dry_run: false }]);
  });
  it("keeps start disabled on failed checks", async () => {
    server.use(http.post("/api/admin/services/app-1/cluster/migrations", () => HttpResponse.json({ checks: [{ name: "disk", ok: false, detail: "Not enough space" }] }, { status: 202 })));
    const user = userEvent.setup();
    mount(<MigrateDialog placement={placement} nodes={nodes} open onOpenChange={() => {}} />);
    await user.click(screen.getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: /^b/ }));
    await user.click(screen.getByRole("button", { name: "Run checks" }));
    expect(await screen.findByText("Not enough space")).toBeVisible();
    expect(screen.getByRole("button", { name: "Migrate app" })).toBeDisabled();
  });
  it("does not allow abort once traffic is switching", async () => {
    server.use(
      http.post("/api/admin/services/app-1/cluster/migrations", async ({ request }) => {
        const body = await request.json() as { dry_run: boolean };
        return HttpResponse.json(body.dry_run ? { checks: [{ name: "target", ok: true, detail: "Ready" }] } : { ...migration, state: "flipping" });
      }),
      http.get("/api/admin/services/app-1/cluster/migrations/m1", () => HttpResponse.json({ ...migration, state: "flipping" })),
    );
    const user = userEvent.setup();
    mount(<MigrateDialog placement={placement} nodes={nodes} open onOpenChange={() => {}} />);
    await user.click(screen.getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: /^b/ }));
    await user.click(screen.getByRole("button", { name: "Run checks" }));
    await screen.findByText("Ready");
    await user.click(screen.getByRole("button", { name: "Migrate app" }));
    await waitFor(() => expect(document.querySelector('[aria-current="step"]')).toHaveTextContent("Switch traffic"));
    expect(screen.queryByRole("button", { name: "Abort migration" })).not.toBeInTheDocument();
  });
  it("shares fetched placements between topology and placement card, and retries history without a false empty state", async () => {
    const fullNodes = nodes.map((n) => ({ ...n, advertise_addr: n.id, repl_lag_secs: 0, rtt_ms: 1, cpu_pct: 10, mem_pct: 20 }));
    let failed = true;
    server.use(
      http.get("/api/admin/cluster/placements", () => HttpResponse.json({ items: [placement] })),
      http.get("/api/admin/cluster/nodes", () => HttpResponse.json(fullNodes)),
      http.get("/api/admin/services/app-1/cluster/migrations", () => failed
        ? HttpResponse.json({ error: { code: "unavailable", message: "History unavailable" } }, { status: 503 })
        : HttpResponse.json({ items: [] })),
    );
    const user = userEvent.setup();
    mount(<><Topology nodes={fullNodes} /><PlacementCard service="app-1" /></>);
    expect(await screen.findByRole("button", { name: "Retry" })).toBeVisible();
    expect(screen.queryByText("No migrations yet.")).not.toBeInTheDocument();
    expect(screen.getAllByText("cached, ready to fallback", { exact: false })).toHaveLength(2);
    failed = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("No migrations yet.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });
  it("reports measured pause and failure details", () => {
    const { rerender } = render(<MigrationProgress migration={{ ...migration, state: "Committed", pause_ms: 12, updated_at: 1700000002000, progress: { bytes_copied: 5242880, bytes_total: 8388608, lag_bytes: 0, lag_ms: 0 } }} />);
    expect(screen.getByText("Measured request hold: 12 ms")).toBeVisible();
    expect(screen.getByText("Total time: 2.0 s")).toBeVisible();
    expect(screen.getByText("5.00 MiB / 8.00 MiB · 0 ms")).toBeVisible();
    rerender(<MigrationProgress migration={{ ...migration, state: "Failed", error: "cannot converge" }} />);
    expect(screen.getByRole("alert")).toHaveTextContent("cannot converge");
  });
});
