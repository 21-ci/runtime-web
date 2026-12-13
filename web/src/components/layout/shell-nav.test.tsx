import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";

import { setCsrfToken } from "@/lib/api";
import { useAppHandlers } from "@/components/features/app-header/fixtures";
import { DEFAULT_PREFERENCES, PREFERENCES_KEY_PREFIX, PREFERENCES_VERSION } from "@/lib/preferences";
import { server } from "@/test/msw";
import { renderAt } from "@/test/render";
import { me, useShellHandlers } from "@/test/shell-fixtures";

beforeEach(() => {
  // The sidebar's width and the folds are device state; each test starts with them unset.
  for (const key of Object.keys(localStorage)) {
    if (key === "rtweb.sidebar" || key.startsWith("ui.collapse.sidebar.")) localStorage.removeItem(key);
  }
  localStorage.setItem(
    `${PREFERENCES_KEY_PREFIX}${me.user.id}`,
    JSON.stringify({ ...DEFAULT_PREFERENCES, v: PREFERENCES_VERSION, onboarded: true }),
  );
  setCsrfToken("csrf-token-1");
  useShellHandlers();
  server.use(http.get("/api/notices", () => HttpResponse.json({ items: [] })));
});

function asAdmin() {
  server.use(http.get("/api/me", () => HttpResponse.json({ ...me, user: { ...me.user, instance_admin: true } })));
}

describe("shell navigation", { timeout: 15_000 }, () => {
  it("org scope lists its pages and Settings", async () => {
    renderAt("/acme");
    const nav = within(await screen.findByRole("navigation", { name: "Organization" }));
    const names = nav.getAllByRole("link").map((l) => l.textContent);
    expect(names).toEqual(["Overview", "Board", "Metrics", "Security", "Activity", "Settings"]);
  });

  it("Settings deep links to Members, Tokens, Usage under the settings scope", async () => {
    renderAt("/acme/settings/members");
    const sub = within(await screen.findByRole("navigation", { name: "Settings sections" }));
    for (const name of ["General", "Members", "Tokens", "Usage", "Alerts", "Preferences"]) {
      expect(sub.getByRole("link", { name })).toBeInTheDocument();
    }
    expect(sub.getByRole("link", { name: "Members" })).toHaveAttribute("aria-current", "page");
    const org = within(screen.getByRole("navigation", { name: "Organization" }));
    expect(org.getByRole("link", { name: "Settings" })).toHaveAttribute("aria-current", "page");
  });

  it("non-admins never see the Instance switch", async () => {
    renderAt("/acme");
    await screen.findByRole("navigation", { name: "Organization" });
    expect(screen.queryByRole("link", { name: "Instance" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Organizations" })).toBeNull();
  });

  it("instance admins get the Instance group under the org pages, and it leads to the admin pages", async () => {
    asAdmin();
    const router = renderAt("/acme");
    await screen.findByRole("navigation", { name: "Organization" });
    const group = await screen.findByRole("navigation", { name: "Instance" });
    await userEvent.click(within(group).getByRole("link", { name: "Organizations" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/orgs"));
    expect(within(group).getByRole("link", { name: "Organizations" })).toHaveAttribute("aria-current", "page");
    // The org's pages stay above it, so the way back is one click.
    const org = within(screen.getByRole("navigation", { name: "Organization" }));
    expect(org.getByRole("link", { name: "Overview" })).toHaveAttribute("href", "/acme");
  });

  it("the sidebar folds to its rail and remembers it", async () => {
    renderAt("/acme");
    await screen.findByRole("navigation", { name: "Organization" });
    const aside = screen.getByRole("complementary", { name: "Sidebar" });
    expect(aside).toHaveAttribute("data-state", "expanded");
    await userEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));
    expect(aside).toHaveAttribute("data-state", "collapsed");
    expect(localStorage.getItem("rtweb.sidebar")).toBe("0");
    // Rows keep their names for assistive technology; a folded list loses only its header.
    expect(within(aside).getByRole("link", { name: "Overview" })).toBeInTheDocument();
    expect(within(aside).queryByRole("navigation", { name: "Projects" })).toBeNull();
    expect(within(aside).getByRole("button", { name: "Switch org" })).toBeInTheDocument();
  });

  it("a project folds its apps and remembers it", async () => {
    renderAt("/acme");
    const aside = (await screen.findByRole("navigation", { name: "Organization" })).closest("aside")!;
    expect(await within(aside).findByRole("link", { name: "Hello" })).toBeInTheDocument();
    await userEvent.click(within(aside).getByRole("button", { name: "Collapse Web" }));
    expect(within(aside).queryByRole("link", { name: "Hello" })).toBeNull();
    expect(localStorage.getItem("ui.collapse.sidebar.project.acme.web")).toBe("0");
    await userEvent.click(within(aside).getByRole("button", { name: "Expand Web" }));
    expect(within(aside).getByRole("link", { name: "Hello" })).toBeInTheDocument();
  });

  it("owners create a project from the Projects group, and a new app from a project row", async () => {
    renderAt("/acme");
    const aside = (await screen.findByRole("navigation", { name: "Organization" })).closest("aside")!;
    // The row action waits for the project roles, as every create control does.
    expect(await within(aside).findByRole("link", { name: "New app in Web" })).toHaveAttribute("href", "/acme/apps/new?project=web");
    await userEvent.click(within(aside).getByRole("button", { name: "New project" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  it("app scope leads with Code, keeps the rest under Tools and shows no instance pages", async () => {
    useAppHandlers({});
    server.use(
      http.get("/api/orgs/:org/apps/:app/versions", () => HttpResponse.json({ items: [], next_cursor: null })),
      http.get("/api/orgs/:org/apps/:app/domains", () => HttpResponse.json({ items: [] })),
      http.get("/api/orgs/:org/apps/:app/files", () => HttpResponse.json({ items: [] })),
    );
    asAdmin();
    renderAt("/acme/apps/hello");
    const nav = within(await screen.findByRole("navigation", { name: "App navigation" }));
    const primary = nav.getAllByRole("link").map((l) => l.textContent);
    expect(primary.slice(0, 5)).toEqual(["Overview", "Code", "Deployments", "Logs", "Settings"]);
    const tools = within(await screen.findByRole("navigation", { name: "Tools" }));
    expect(tools.getAllByRole("link").map((l) => l.textContent)).toEqual(["Analytics", "Data", "Dependencies"]);
    // Inside a service the sidebar is that service's: the instance's pages stay with the organization's.
    expect(screen.queryByRole("navigation", { name: "Instance" })).toBeNull();
  });

  it("command menu qualifies labels by scope", async () => {
    asAdmin();
    renderAt("/acme");
    await within(await screen.findByRole("main")).findAllByRole("link", { name: "Hello" });
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(await screen.findByRole("option", { name: /Settings: Members/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Settings: Usage/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Instance: users/ })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /^Audit log$/ })).toBeNull();
  });

  it("mobile drawer opens, navigates, closes and returns focus to its trigger", async () => {
    const router = renderAt("/acme");
    const open = await screen.findByRole("button", { name: "Open navigation" });
    await userEvent.click(open);
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("link", { name: "Activity" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/acme/settings/audit"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(open));
  });
});
