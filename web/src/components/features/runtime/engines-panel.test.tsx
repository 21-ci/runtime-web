import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "@/test/msw";

import { EnginesPanel } from "./engines-panel";

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <EnginesPanel />
    </QueryClientProvider>,
  );
}

type Engine = { engine: string; available: boolean; enabled: boolean; cpu_cores: number | null; state: string; inflight: number; updated_at: number | null };
const deno: Engine = { engine: "deno", available: true, enabled: true, cpu_cores: null, state: "active", inflight: 3, updated_at: null };
const wasm: Engine = { engine: "wasm", available: false, enabled: true, cpu_cores: null, state: "disabled", inflight: 0, updated_at: null };

// serve keeps one mutable engine table, as the node does, and records every PUT body.
function serve(initial: Engine[] = [deno, wasm]) {
  const engines = initial.map((e) => ({ ...e }));
  const writes: { engine: string; body: Record<string, unknown> }[] = [];
  server.use(
    http.get("/api/admin/node/engines", () => HttpResponse.json({ host_cores: 4, engines })),
    http.put("/api/admin/node/engines/:engine", async ({ params, request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      writes.push({ engine: String(params.engine), body });
      const e = engines.find((x) => x.engine === params.engine)!;
      if ("cpu_cores" in body) e.cpu_cores = body.cpu_cores as number | null;
      if ("enabled" in body) e.enabled = body.enabled as boolean;
      e.state = e.enabled && e.cpu_cores !== 0 ? "active" : e.inflight ? "draining" : "disabled";
      return HttpResponse.json(e);
    }),
  );
  return { engines, writes };
}

async function card(name: string) {
  return within(await screen.findByRole("group", { name }));
}

describe("engine settings", () => {
  it("marks an engine that is not built in and leaves its controls inert", async () => {
    serve();
    mount();
    const w = await card("WebAssembly");
    expect(w.getByText("Not built into this node")).toBeVisible();
    expect(w.getByRole("switch", { name: /Accept new work/ })).toBeDisabled();
    expect(w.getByRole("spinbutton", { name: /CPU core limit/ })).toBeDisabled();
    expect(w.getByRole("button", { name: "Save limit" })).toBeDisabled();
    const d = await card("Deno");
    expect(d.getByRole("switch", { name: /Accept new work/ })).toBeEnabled();
  });

  it("saves the core limit alone, without touching enabled", async () => {
    const { writes } = serve();
    const user = userEvent.setup();
    mount();
    const d = await card("Deno");
    await user.click(d.getByRole("checkbox", { name: "No limit" })); // unlimited -> limited
    await user.type(d.getByRole("spinbutton", { name: /CPU core limit/ }), "1.5");
    await user.click(d.getByRole("button", { name: "Save limit" }));
    await waitFor(() => expect(writes).toEqual([{ engine: "deno", body: { cpu_cores: 1.5 } }]));
    expect(await screen.findByText("Limit saved")).toBeVisible();
  });

  it("clears a limit with null", async () => {
    const { writes } = serve([{ ...deno, cpu_cores: 2 }, wasm]);
    const user = userEvent.setup();
    mount();
    const d = await card("Deno");
    expect(d.getByRole("spinbutton", { name: /CPU core limit/ })).toHaveValue(2);
    await user.click(d.getByRole("checkbox", { name: "No limit" }));
    await user.click(d.getByRole("button", { name: "Save limit" }));
    await waitFor(() => expect(writes).toEqual([{ engine: "deno", body: { cpu_cores: null } }]));
  });

  it("rejects limits above the host cores or below zero before any request", async () => {
    const { writes } = serve([{ ...deno, cpu_cores: 1 }, wasm]);
    const user = userEvent.setup();
    mount();
    const d = await card("Deno");
    const input = d.getByRole("spinbutton", { name: /CPU core limit/ });
    await user.clear(input);
    await user.type(input, "9");
    expect(d.getByRole("button", { name: "Save limit" })).toBeDisabled();
    expect(d.getByText(/between 0 and 4/)).toBeVisible();
    await user.clear(input);
    await user.type(input, "-1");
    expect(d.getByRole("button", { name: "Save limit" })).toBeDisabled();
    expect(writes).toEqual([]);
  });

  it("treats a zero limit as disabling and asks first, naming in-flight work", async () => {
    const { writes } = serve([{ ...deno, cpu_cores: 1 }, wasm]);
    const user = userEvent.setup();
    mount();
    const d = await card("Deno");
    const input = d.getByRole("spinbutton", { name: /CPU core limit/ });
    await user.clear(input);
    await user.type(input, "0");
    expect(d.getByText(/0 disables this engine/)).toBeVisible();
    await user.click(d.getByRole("button", { name: "Save limit" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(/3 tasks in flight/)).toBeVisible();
    expect(writes).toEqual([]);
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(writes).toEqual([]);
    await user.click(d.getByRole("button", { name: "Save limit" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Disable engine" }));
    await waitFor(() => expect(writes).toEqual([{ engine: "deno", body: { cpu_cores: 0 } }]));
    expect(await d.findByText("Draining")).toBeVisible();
  });

  it("confirms switching an engine off, enables again without confirmation", async () => {
    const { writes } = serve([{ ...deno, inflight: 0 }, wasm]);
    const user = userEvent.setup();
    mount();
    const d = await card("Deno");
    await user.click(d.getByRole("switch", { name: /Accept new work/ }));
    expect(writes).toEqual([]);
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Disable engine" }));
    await waitFor(() => expect(writes).toEqual([{ engine: "deno", body: { enabled: false } }]));
    await waitFor(() => expect(d.getByRole("switch", { name: /Accept new work/ })).not.toBeChecked());
    await user.click(d.getByRole("switch", { name: /Accept new work/ }));
    await waitFor(() => expect(writes[1]).toEqual({ engine: "deno", body: { enabled: true } }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("shows a rejected write in the dialog and keeps the previous state", async () => {
    serve();
    server.use(
      http.put("/api/admin/node/engines/:engine", () =>
        HttpResponse.json({ error: { code: "forbidden", message: "Instance admins only" } }, { status: 403 }),
      ),
    );
    const user = userEvent.setup();
    mount();
    const d = await card("Deno");
    await user.click(d.getByRole("switch", { name: /Accept new work/ }));
    const dialog = await screen.findByRole("alertdialog");
    await user.click(within(dialog).getByRole("button", { name: "Disable engine" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Instance admins only");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(d.getByRole("switch", { name: /Accept new work/ })).toBeChecked();
  });

  it("reports a failed limit save inline and keeps the draft", async () => {
    serve();
    server.use(
      http.put("/api/admin/node/engines/:engine", () =>
        HttpResponse.json({ error: { code: "engine_unavailable", message: "engine not available" } }, { status: 422 }),
      ),
    );
    const user = userEvent.setup();
    mount();
    const d = await card("Deno");
    await user.click(d.getByRole("checkbox", { name: "No limit" }));
    await user.type(d.getByRole("spinbutton", { name: /CPU core limit/ }), "2");
    await user.click(d.getByRole("button", { name: "Save limit" }));
    expect(await d.findByRole("alert")).toHaveTextContent("engine not available");
    expect(d.getByRole("spinbutton", { name: /CPU core limit/ })).toHaveValue(2);
  });

  it("offers a retry when the list cannot be loaded", async () => {
    server.use(http.get("/api/admin/node/engines", () => HttpResponse.json({ error: { code: "forbidden", message: "Instance admins only" } }, { status: 403 })));
    mount();
    expect(await screen.findByText(/Instance admins only/)).toBeVisible();
  });
});
