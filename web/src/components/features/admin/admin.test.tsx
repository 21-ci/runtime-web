import { configure, screen, waitFor, within } from "@testing-library/react";
import { markOnboarded } from "@/test/onboarded";
import { toNodeConfig } from "./use-admin";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { setCsrfToken } from "@/lib/api";
import { setLanguage } from "@/lib/i18n";
import { server } from "@/test/msw";
import { renderAt } from "@/test/render";
import { me, useShellHandlers } from "@/test/shell-fixtures";
import { pickOption } from "@/test/select";

const adminMe = { ...me, user: { ...me.user, instance_admin: true } };

const adminUsers = [
  {
    id: "usr_1",
    email: "ada@example.test",
    name: "Ada",
    instance_admin: true,
    must_change_password: false,
    disabled: false,
    totp_enabled: false,
    created_at: 1,
  },
  {
    id: "usr_2",
    email: "grace@example.test",
    name: "Grace",
    instance_admin: false,
    must_change_password: false,
    disabled: false,
    totp_enabled: true,
    created_at: 2,
  },
];

const adminOrgs = [{ id: "org_1", slug: "acme", name: "Acme", created_at: 1, role: null }];

// adminHandlers serves the instance-admin reads every admin page makes on first render.
function adminHandlers() {
  return [
    http.get("/api/me", () => HttpResponse.json(adminMe)),
    http.get("/api/admin/users", () => HttpResponse.json({ items: adminUsers, next_cursor: null })),
    http.get("/api/admin/orgs", () => HttpResponse.json({ items: adminOrgs })),
    http.get("/api/admin/invites", () => HttpResponse.json({ items: [] })),
    http.get("/api/admin/orgs/:org/usage", () => HttpResponse.json({ items: [] })),
    http.get("/api/admin/audit", () => HttpResponse.json({ items: [], next_cursor: null })),
  ];
}

// useAdminFixtures serves the shell reads plus the instance-admin reads, after the non-admin shell
// defaults so the admin /api/me wins.
function useAdminFixtures() {
  useShellHandlers();
  server.use(...adminHandlers());
}

// The first route render transforms the page modules, which can take over the default 1s wait.
configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 15_000 });

beforeEach(() => {
  setCsrfToken(null);
});

describe("admin pages", () => {
  it("non-admin is redirected from /admin", async () => {
    // The shell fixture signs in a non-admin user, so the admin gate must bounce the route.
    useShellHandlers();
    const router = renderAt("/admin/users");
    await waitFor(() => expect(router.state.location.pathname).not.toMatch(/^\/admin/));
  });

  it("temp password shown once", async () => {
    useAdminFixtures();
    server.use(
      http.post("/api/admin/users", async ({ request }) => {
        const body = (await request.json()) as { email: string };
        return HttpResponse.json(
          {
            user: { ...adminUsers[1], id: "usr_3", email: body.email, name: "Linus" },
            temp_password: "Tmp-Pass-9xQ2-belt",
          },
          { status: 201 },
        );
      }),
    );
    renderAt("/admin/users");

    await userEvent.click(await screen.findByRole("button", { name: /new user/i }));
    const dialog = await screen.findByRole("dialog", { name: /new user/i });
    await userEvent.type(within(dialog).getByLabelText(/email/i), "linus@example.test");
    await userEvent.type(within(dialog).getByLabelText(/^name/i), "Linus");
    await userEvent.click(within(dialog).getByRole("button", { name: /create user/i }));

    expect(await within(dialog).findByText("Tmp-Pass-9xQ2-belt")).toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: /copy/i })).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: /done/i }));
    await waitFor(() => expect(screen.queryByText("Tmp-Pass-9xQ2-belt")).not.toBeInTheDocument());
  });

  it("invite link shown once", async () => {
    useAdminFixtures();
    const link = "https://rt.example.test/invite/tok-abc123";
    server.use(
      http.post("/api/admin/invites", () =>
        HttpResponse.json(
          {
            invite: {
              id: "inv_1",
              email: "linus@example.test",
              org: null,
              role: null,
              created_by: { id: "usr_1", name: "Ada" },
              created_at: 1,
              expires_at: 2,
            },
            link,
          },
          { status: 201 },
        ),
      ),
    );
    renderAt("/admin/users");

    await userEvent.click(await screen.findByRole("button", { name: /create invite link/i }));
    const dialog = await screen.findByRole("dialog", { name: /invite link/i });
    await userEvent.type(within(dialog).getByLabelText(/email/i), "linus@example.test");
    await userEvent.click(within(dialog).getByRole("button", { name: /create invite link/i }));

    expect(await within(dialog).findByText(link)).toBeInTheDocument();
    expect(within(dialog).getByText(/shown once/i)).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: /done/i }));
    await waitFor(() => expect(screen.queryByText(link)).not.toBeInTheDocument());
  });

  it("reset 2fa requires confirmation", async () => {
    useAdminFixtures();
    let resets = 0;
    server.use(
      http.delete("/api/admin/users/:id/totp", () => {
        resets += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderAt("/admin/users");

    await userEvent.click(await screen.findByRole("button", { name: /actions for grace/i }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /reset 2fa/i }));
    const dialog = await screen.findByRole("alertdialog", { name: /reset 2fa for grace/i });
    expect(resets).toBe(0);

    await userEvent.click(within(dialog).getByRole("button", { name: /reset 2fa/i }));
    await waitFor(() => expect(resets).toBe(1));
  });

  it("delete user explains the soft delete", async () => {
    useAdminFixtures();
    renderAt("/admin/users");

    await userEvent.click(await screen.findByRole("button", { name: /actions for grace/i }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /delete user/i }));
    const dialog = await screen.findByRole("alertdialog", { name: /delete grace/i });
    expect(within(dialog).getByText(/disables the account/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/anonymizes/i)).toBeInTheDocument();
  });

  it("admin audit filters by org and actor", async () => {
    useAdminFixtures();
    const seen: URLSearchParams[] = [];
    server.use(
      http.get("/api/admin/audit", ({ request }) => {
        seen.push(new URL(request.url).searchParams);
        return HttpResponse.json({ items: [], next_cursor: null });
      }),
    );
    renderAt("/admin/audit");

    const orgSelect = await screen.findByLabelText(/organization/i);
        await pickOption(userEvent, orgSelect, /Acme/);

    const actorSelect = await screen.findByLabelText(/actor/i);
        await pickOption(userEvent, actorSelect, /Grace/);

    await waitFor(() => expect(seen.at(-1)?.get("org")).toBe("acme"));
    expect(seen.at(-1)?.get("actor")).toBe("usr_2");
  });
});

const settings = {
  public_url: "https://console.example.test",
  require_2fa: false,
  password_login_disabled: false,
  providers: [
    { id: "github", enabled: false, client_id: "", client_secret_set: false },
    { id: "google", enabled: false, client_id: "", client_secret_set: false },
    { id: "oidc", enabled: false, client_id: "", client_secret_set: false, issuer: "", name: "" },
  ],
};

const domains = {
  items: [
    {
      id: "dom_1",
      host: "a.example.test",
      app: "hello",
      status: "active",
      txt_name: "_rtweb.a.example.test",
      txt_value: "0".repeat(32),
      cname_target: "router.example.test",
      last_checked_at: null,
      verified_at: null,
      cert_status: "issued",
      cert_not_after: 1_900_000_000_000,
      cert_error: null,
      created_at: 1,
      org: { slug: "acme", name: "Acme" },
    },
    {
      id: "dom_2",
      host: "b.example.test",
      app: "shop",
      status: "pending",
      txt_name: "_rtweb.b.example.test",
      txt_value: "1".repeat(32),
      cname_target: "router.example.test",
      last_checked_at: null,
      verified_at: null,
      cert_status: "none",
      cert_not_after: null,
      cert_error: null,
      created_at: 1,
      org: { slug: "beta", name: "Beta" },
    },
  ],
};

// useAdminStubs signs in an instance admin and answers every admin read the four pages make.
function useAdminStubs() {
  useAdminFixtures();
  server.use(
    http.get("/api/admin/node/status", () => HttpResponse.json({ state: "running", uptime_s: 3600 })),
    http.get("/api/admin/node/scheduler", () => HttpResponse.json({ queued: 7, uptime_ms: 60_000 })),
    http.get("/api/admin/node/config", () =>
      HttpResponse.json({ degradation_mode: "shed", default_profile: "small", rate_limit: { rps: 10 } }),
    ),
    http.get("/api/admin/node/cache", () => HttpResponse.json({ entries: 42, hit_ratio: 0.93 })),
    http.get("/api/admin/domains", () => HttpResponse.json(domains)),
    http.get("/api/admin/settings", () => HttpResponse.json(settings)),
  );
}

describe("admin pages in the console shell", () => {
  beforeEach(() => {
    localStorage.clear();
    markOnboarded();
  });

  it("render inside the main shell with the Instance group", async () => {
    useAdminFixtures();
    renderAt("/admin/users");
    expect(await screen.findByRole("heading", { level: 1, name: "Users" })).toBeInTheDocument();

    // Same shell as an org page: brand, breadcrumbs with the last org crumb, search, account menu, scope tabs.
    // The shell keeps an org in scope once the org list loads.
    expect(await screen.findByRole("link", { name: /Organization:/, hidden: true })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Account menu" })).toBeInTheDocument();
    expect(screen.queryByText(/back to console/i)).toBeNull();

    const instance = screen.getByRole("navigation", { name: "Instance" });
    expect(within(instance).getByRole("link", { name: "Users" }).getAttribute("aria-current")).toBe("page");
    expect(within(instance).getByRole("link", { name: "Node health" }).getAttribute("href")).toBe("/admin/node");

    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(crumbs).getByText("Instance").getAttribute("aria-current")).toBe("page");
  });

  it("keep the org the user last opened in the switcher", async () => {
    useAdminFixtures();
    localStorage.setItem("rt-last-org", "beta");
    renderAt("/admin/orgs");
    const crumb = await screen.findByRole("link", { name: /Organization:/, hidden: true });
    await waitFor(() => expect(crumb).toHaveTextContent("Beta"));
  });

  it("offer instance pages in the command menu", async () => {
    useAdminFixtures();
    const router = renderAt("/admin/users");
    await userEvent.click((await screen.findAllByRole("button", { name: "Search" }))[0]);
    await userEvent.click(await screen.findByRole("option", { name: /Instance: node/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/node"));
  });

  it("org pages show the Instance group to instance admins", async () => {
    useAdminFixtures();
    const router = renderAt("/acme");
    // The instance pages are a group in the same sidebar, under the org's own pages.
    const group = await screen.findByRole("navigation", { name: "Instance" });
    expect(within(group).getByRole("link", { name: "Organizations" })).toHaveAttribute("href", "/admin/orgs");
    await userEvent.click(within(group).getByRole("link", { name: "Runtime" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/admin/runtime"));
    await screen.findByRole("heading", { level: 1 });
    expect(within(screen.getByRole("navigation", { name: "Organization" })).getByRole("link", { name: "Overview" })).toHaveAttribute("href", "/acme");
  });

  it("org pages hide the Instance group from other users", async () => {
    useShellHandlers();
    renderAt("/acme");
    await screen.findByRole("navigation", { name: "Organization" });
    await userEvent.click(await screen.findByRole("button", { name: "Account menu" }));
    await screen.findByRole("menuitem", { name: /Account security/ });
    expect(screen.queryByRole("menuitem", { name: "Instance" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Organizations" })).toBeNull();
  });
});

describe("admin node", () => {
  it("drain requires typed confirmation", async () => {
    useAdminStubs();
    const drain = vi.fn();
    server.use(
      http.post("/api/admin/node/drain", async ({ request }) => {
        drain(await request.json());
        return HttpResponse.json({ draining: true }, { status: 202 });
      }),
    );
    renderAt("/admin/node");

    await userEvent.click(await screen.findByRole("button", { name: "Drain node" }));
    const dialog = await screen.findByRole("dialog");
    const confirm = within(dialog).getByRole("button", { name: "Drain node" });
    expect(confirm).toBeDisabled();

    await userEvent.type(within(dialog).getByLabelText("Type drain to confirm"), "drain");
    expect(confirm).toBeEnabled();
    await userEvent.click(confirm);
    await waitFor(() => expect(drain).toHaveBeenCalledWith({ confirm: "drain" }));
  });

  it("reads the runtime's real config shape into the form", () => {
    // No rate_limit key: the node did not report one, so the form must not treat it as empty.
    expect(toNodeConfig({ node: { default_profile: "balanced" } }, "normal")).toEqual({ degradation_mode: "normal", default_profile: "balanced" });
  });

  it("node config form has only three fields", async () => {
    useAdminStubs();
    renderAt("/admin/node");

    const form = await screen.findByRole("form", { name: "Node configuration" });
    const names = within(form)
      .getAllByRole("textbox")
      .map((field) => field.getAttribute("name"))
      .filter((name): name is string => name !== null)
      .sort();
    // The rate limit is a set of key and value rows, so its inputs carry no name.
    expect(names).toEqual(["default_profile", "degradation_mode"]);
    expect(within(form).getByRole("button", { name: "Add setting" })).toBeInTheDocument();
    expect(within(form).getByText("applies after restart")).toBeInTheDocument();
  });

  it("status and scheduler cards render", async () => {
    useAdminStubs();
    renderAt("/admin/node");
    const scheduler = await screen.findByRole("region", { name: "Scheduler" });
    expect(within(scheduler).queryByText("Raw")).toBeNull();
    expect(await within(scheduler).findByText("Running for")).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Status" })).toBeInTheDocument();
  });

  it("writes the fields that matter by hand, rounded, and leaves the rest to Raw", async () => {
    useAdminStubs();
    server.use(
      http.get("/api/admin/node/status", () =>
        HttpResponse.json({ version: "1.2.3", mode: "shed", processors: 4, host: { load: [1.36083984375, 1, 1], disk: { path_label: "data", free_bytes: 1024, total_bytes: 2048 } } }),
      ),
      http.get("/api/admin/node/scheduler", () =>
        HttpResponse.json({ grq: { deno: 1, wasm: 2, build: 0 }, procs: [{ id: 0, kind: "deno", status: "idle" }] }),
      ),
    );
    renderAt("/admin/node");
    expect(await screen.findByText("Shedding load")).toBeInTheDocument();
    expect(await screen.findByText("1.36 / 1.00 / 1.00")).toBeInTheDocument();
    expect(await screen.findByText("Waiting in shared queues")).toBeInTheDocument();
    expect(screen.queryByText("Grq")).toBeNull();
    expect(screen.queryByText("Path label")).toBeNull();
    expect(screen.queryByRole("region", { name: "Procs" })).toBeNull();
  });

  it("warns when the node has no backups", async () => {
    useAdminStubs();
    server.use(http.get("/api/admin/backups/status", () => HttpResponse.json({ enabled: false, schedule: "", last_ok_at: null, last_failure: null, next_at: null, running_id: null, destination: null })));
    renderAt("/admin/node");
    expect(await screen.findByText("No backups are configured")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Set up backups" })).toHaveAttribute("href", "/admin/backups");
  });
});

describe("admin cache", () => {
  it("cache view renders", async () => {
    useAdminStubs();
    renderAt("/admin/cache");
    expect(await screen.findByRole("heading", { name: "Cache" })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Most used versions" })).toBeInTheDocument();
    expect(screen.queryByText("Raw")).toBeNull();
  });

  it("maps digests to App and version and rounds the hit rate", async () => {
    useAdminStubs();
    server.use(
      http.get("/api/admin/node/cache", () =>
        HttpResponse.json({
          deno: { t1_entries: 2, t1_bytes: 2048, t2_entries: 1, t2_bytes: 1024, hits: 2, misses: 1, loads_inflight: 0, builds_inflight: 0 },
          top: { deno: ["sha256:aaaaaaaaaaaaaaaaaaaa", "sha256:bbbbbbbbbbbbbbbbbbbb"], wasm: [] },
          owners: { "sha256:aaaaaaaaaaaaaaaaaaaa": { org: "acme", app: "todo", version: 3 } },
        }),
      ),
    );
    renderAt("/admin/cache");
    expect(await screen.findByText("todo")).toBeInTheDocument();
    expect(screen.getByText("67%")).toBeInTheDocument();
    expect(screen.getByText("System or removed app")).toBeInTheDocument();
    expect(screen.getAllByText("System app")).toHaveLength(2);
    expect(screen.queryByText("–")).toBeNull();
    expect(screen.getByText("aaaaaaaaaaaa")).toBeInTheDocument();
  });

  it("renders in Russian", async () => {
    await setLanguage("ru");
    try {
      useAdminStubs();
      renderAt("/admin/cache");
      expect(await screen.findByRole("heading", { name: "Кэш" })).toBeInTheDocument();
    } finally {
      await setLanguage("en");
    }
  });
});

describe("admin domains", () => {
  it("admin domain view lists all orgs", async () => {
    useAdminStubs();
    renderAt("/admin/domains");
    expect(await screen.findByText("a.example.test")).toBeInTheDocument();
    expect(screen.getByText("b.example.test")).toBeInTheDocument();
    // The org switcher also names an org, so read the table.
    const table = screen.getByRole("table");
    expect(within(table).getByText("Acme")).toBeInTheDocument();
    expect(within(table).getByText("Beta")).toBeInTheDocument();
    expect(screen.getByText("issued")).toBeInTheDocument();
    expect(screen.getByText("none")).toBeInTheDocument();
  });
});

describe("admin instance settings", () => {
  it("sso-only toggle disabled without provider", async () => {
    useAdminStubs();
    renderAt("/admin/settings");
    const sso = await screen.findByRole("switch", { name: "Disable password login (SSO only)" });
    expect(sso).toBeDisabled();
  });

  it("require 2fa toggle saves", async () => {
    useAdminStubs();
    const put = vi.fn();
    server.use(
      http.put("/api/admin/settings", async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        put(body);
        return HttpResponse.json({ ...settings, require_2fa: true });
      }),
    );
    renderAt("/admin/settings");

    await userEvent.click(await screen.findByRole("switch", { name: "Require 2FA for all users" }));
    await userEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(put).toHaveBeenCalledWith(expect.objectContaining({ require_2fa: true })));
  });

  it("client secret is write-only and shows set badge", async () => {
    useAdminStubs();
    server.use(
      http.get("/api/admin/settings", () =>
        HttpResponse.json({
          ...settings,
          providers: [{ ...settings.providers[0], enabled: true, client_id: "gh", client_secret_set: true }, ...settings.providers.slice(1)],
        }),
      ),
    );
    renderAt("/admin/settings");
    expect(await screen.findByText("Secret set")).toBeInTheDocument();
    const secret = screen.getByLabelText("GitHub client secret");
    expect(secret).toHaveValue("");
  });

  it("shows field error when server rejects sso-only", async () => {
    useAdminStubs();
    server.use(
      http.get("/api/admin/settings", () =>
        HttpResponse.json({
          ...settings,
          providers: [{ ...settings.providers[0], enabled: true, client_id: "gh", client_secret_set: true }, ...settings.providers.slice(1)],
        }),
      ),
      http.put("/api/admin/settings", () =>
        HttpResponse.json(
          { error: { code: "invalid", message: "invalid", details: { fields: { password_login_disabled: "Configure an SSO provider first." } } } },
          { status: 422 },
        ),
      ),
    );
    renderAt("/admin/settings");
    await userEvent.click(await screen.findByRole("switch", { name: "Disable password login (SSO only)" }));
    await userEvent.click(screen.getByRole("button", { name: "Save settings" }));
    expect(await screen.findByText("Configure an SSO provider first.")).toBeInTheDocument();
  });
});

describe("admin pages copy", () => {
  it.each(["/admin/node", "/admin/cache", "/admin/domains", "/admin/settings"])("no plan or billing UI on %s", async (path) => {
    useAdminStubs();
    renderAt(path);
    await waitFor(() => expect(document.querySelectorAll('[aria-busy="true"]').length).toBe(0));
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(/\bplan\b/i);
    expect(text).not.toMatch(/upgrade/i);
    expect(text).not.toMatch(/billing/i);
  });
});
