import { screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";

import { setCsrfToken } from "@/lib/api";
import { server } from "@/test/msw";
import { renderAt } from "@/test/render";
import { apps, useShellHandlers } from "@/test/shell-fixtures";

const err = (status: number, code: string, headers?: Record<string, string>) =>
  HttpResponse.json({ error: { code, message: "upstream says secret-body" } }, { status, headers });

beforeEach(() => {
  setCsrfToken(null);
  // The welcome gate is a modal on first run; this suite is about the landing page itself.
  for (const scope of ["usr_1", "device"]) localStorage.setItem(`rtweb.prefs.v1:${scope}`, JSON.stringify({ v: 1, density: "comfortable", theme: "system", mode: "guided", onboarded: true }));
  server.use(
    http.get("/api/orgs/:org/apps/:app/versions", () => HttpResponse.json({ items: [] })),
    http.get("/api/notices", () => HttpResponse.json({ items: [] })),
    http.get("/api/orgs/:org/apps/:app/domains", () => HttpResponse.json({ items: [] })),
  );
});

describe("org landing resilience", { timeout: 15_000 }, () => {
  it("explains a refused runtime credential as an unprovisioned org, keeps Create app and the activity feed", async () => {
    useShellHandlers();
    server.use(
      http.get("/api/orgs/:org/projects", () => err(502, "runtime_unauthorized")),
      http.get("/api/orgs/:org/apps", () => err(502, "runtime_unauthorized")),
    );
    renderAt("/acme");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/not provisioned on the runtime/i);
    expect(alert).not.toHaveTextContent("secret-body");
    expect(within(alert).getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Create app" })).toHaveAttribute("href", "/acme/apps/new");
    const actions = await screen.findByRole("region", { name: "Quick actions" });
    expect(within(actions).getByRole("link", { name: "New app" })).toBeInTheDocument();
    expect((await screen.findAllByText("No activity yet")).length).toBeGreaterThan(0);
  });

  it("shows a compact retry for a failed projects read without hiding apps-independent widgets", async () => {
    useShellHandlers();
    server.use(http.get("/api/orgs/:org/projects", () => err(500, "internal")));
    renderAt("/acme");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/projects/i);
    expect(alert).not.toHaveTextContent("secret-body");
    expect(within(alert).getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect((await screen.findAllByText("No activity yet")).length).toBeGreaterThan(0);
    expect(screen.getByRole("region", { name: "Quick actions" })).toBeInTheDocument();
  });

  it("retries a 429 by itself after retry_after", async () => {
    useShellHandlers();
    let calls = 0;
    server.use(
      http.get("/api/orgs/:org/apps", () => {
        calls += 1;
        if (calls === 1) return err(429, "rate_limited", { "Retry-After": "1" });
        return HttpResponse.json({ items: apps, next_cursor: null });
      }),
    );
    renderAt("/acme");
    expect(await screen.findByText(/retrying/i)).toBeInTheDocument();
    const grid = await screen.findByRole("region", { name: "Projects" });
    expect(await within(grid).findByRole("link", { name: "Hello" }, { timeout: 4000 })).toBeInTheDocument();
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("offers Git, upload and code when there are no apps yet", async () => {
    useShellHandlers();
    server.use(http.get("/api/orgs/:org/apps", () => HttpResponse.json({ items: [], next_cursor: null })));
    renderAt("/acme");
    const first = await screen.findByRole("region", { name: "Deploy your first app" });
    expect(within(first).getByRole("link", { name: /Connect Git/ })).toHaveAttribute("href", "/acme/apps/new");
    expect(within(first).getByRole("link", { name: /Upload an artifact/ })).toHaveAttribute("href", "/acme/apps/new");
    expect(within(first).getByRole("link", { name: /Write code/ })).toHaveAttribute("href", "/acme/apps/new");
  });

  it("hides first-run choices once an app exists", async () => {
    useShellHandlers();
    renderAt("/acme");
    await screen.findAllByRole("link", { name: /^Web/ });
    expect(screen.queryByRole("region", { name: "Deploy your first app" })).toBeNull();
  });
});
