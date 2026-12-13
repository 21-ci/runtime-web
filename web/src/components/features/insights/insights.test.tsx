import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import type { ReactElement, ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import { server } from "@/test/msw";
import { Canvas } from "../canvas/canvas";
import { McpPage } from "../mcp/mcp-page";
import { MetricsPage } from "./metrics-page";
import { SecurityPage } from "./security-page";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children?: ReactNode }) => <a href="#">{children}</a>,
}));

function wrap(ui: ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

const svc = { slug: "api", name: "API", project: "shop", environment: "prod" };

describe("Canvas", () => {
  it("zooms with the buttons", async () => {
    wrap(<Canvas label="board" nodes={[{ id: "a", x: 0, y: 0, w: 100, h: 40, content: "A" }]} edges={[]} />);
    const before = screen.getByText(/^\d+%$/).textContent;
    await userEvent.click(screen.getByRole("button", { name: /zoom in/i }));
    expect(screen.getByText(/^\d+%$/).textContent).not.toBe(before);
  });
});

describe("MetricsPage", () => {
  it("lists services and requests another window", async () => {
    const seen: string[] = [];
    server.use(http.get("/api/orgs/acme/metrics", ({ request }) => {
      seen.push(new URL(request.url).searchParams.get("window") ?? "");
      return HttpResponse.json({ window: "5m", at: 1, step_s: 30, truncated: false, services: [{ ...svc, build_state: "ready", inflight: 0, requests: 120, errors: 3, error_rate: 0.025, rps: 2, p50_ms: 12, p95_ms: 80, p99_ms: 90, running: 1, queued: 0, limit: 4, sockets: 0, series: [], failed: false }] });
    }));
    wrap(<MetricsPage org="acme" />);
    expect(await screen.findByText("API")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "1 h" }));
    await waitFor(() => expect(seen).toContain("1h"));
  });
});

describe("SecurityPage", () => {
  it("shows severity counts and rescans a service", async () => {
    let body: unknown;
    server.use(
      http.get("/api/orgs/acme/security", () => HttpResponse.json({ scan_enabled: true, truncated: false, totals: { critical: 1, high: 0, medium: 0, low: 0 }, services: [{ ...svc, live_version: 2, scanned_at: 1, dependencies: 10, counts: { critical: 1, high: 0, medium: 0, low: 0 }, acknowledged: 0, lock_enabled: false, blocked: null }] })),
      http.post("/api/orgs/acme/security/rescan", async ({ request }) => { body = await request.json(); return HttpResponse.json({ rows: [], failed: [] }); }),
    );
    wrap(<SecurityPage org="acme" canScan />);
    expect(await screen.findByText("API")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /rescan services/i }));
    await waitFor(() => expect(body).toEqual({ apps: ["api"] }));
  });
});

describe("McpPage", () => {
  it("lists connections and tests one", async () => {
    let tested = false;
    server.use(
      http.get("/api/orgs/acme/mcp/connections", () => HttpResponse.json({ items: [{ id: "c1", name: "docs", url: "https://mcp.example.com/mcp", auth: "bearer", status: "ready", scope: null, issuer: null, client_id: null, expires_at: null, last_error: null, created_at: 1 }] })),
      http.post("/api/orgs/acme/mcp/connections/c1/test", () => { tested = true; return HttpResponse.json({ ok: true, server: { name: "docs", version: "1" }, tools: [{ name: "search", description: null }] }); }),
    );
    wrap(<McpPage org="acme" role="admin" />);
    expect(await screen.findByText("docs")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Test" }));
    await waitFor(() => expect(tested).toBe(true));
    expect(await screen.findByText("search")).toBeInTheDocument();
  });
});
