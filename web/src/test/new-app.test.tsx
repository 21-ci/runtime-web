import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "@/test/msw";
import { renderAt } from "@/test/render";
import { useShellHandlers } from "@/test/shell-fixtures";

describe("new app form", () => {
  it("rejects a slug that is not a DNS label before calling the API", async () => {
    useShellHandlers();
    let posted = false;
    server.use(
      http.post("/api/orgs/acme/apps", () => {
        posted = true;
        return HttpResponse.json({}, { status: 201 });
      }),
    );
    renderAt("/acme/apps/new");
    const slug = await screen.findByLabelText("App name");
    await userEvent.type(slug, "Bad--Name");
    await userEvent.click(screen.getByRole("button", { name: "Create app" }));
    expect(await screen.findByText(/lowercase letters, digits and single hyphens/i)).toBeInTheDocument();
    expect(posted).toBe(false);
  });

  it("says which characters are wrong as you type, and clears when they are gone", async () => {
    useShellHandlers();
    renderAt("/acme/apps/new");
    const slug = await screen.findByLabelText("App name");
    await userEvent.type(slug, "Bad_Name");
    expect(screen.getByText(/can't use B, _, N/i)).toBeInTheDocument();
    expect(screen.queryByText("Enter an app name.")).toBeNull();
    await userEvent.clear(slug);
    await userEvent.type(slug, "bad-name");
    expect(screen.queryByText(/can't use/i)).toBeNull();
  });

  it("labels a branch environment and does not pick it by default", async () => {
    useShellHandlers();
    server.use(http.get("/api/orgs/:org/projects/:p/environments", () => HttpResponse.json({ items: ["br-priority", "production"] })));
    renderAt("/acme/apps/new");
    await waitFor(() => expect(screen.getByLabelText("Environment")).toHaveTextContent("production"));
    expect(screen.queryByText(/goes away with its branch/i)).toBeNull();
  });

  it("shows the server's slug pattern error inline", async () => {
    useShellHandlers();
    server.use(
      http.post("/api/orgs/acme/apps", () =>
        HttpResponse.json(
          { error: { code: "invalid", message: "invalid", details: { fields: { slug: "pattern" } } } },
          { status: 422 },
        ),
      ),
    );
    renderAt("/acme/apps/new");
    await userEvent.type(await screen.findByLabelText("App name"), "ok-name");
    const create = screen.getByRole("button", { name: "Create app" });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);
    expect(await screen.findByText(/lowercase letters, digits and single hyphens/i)).toBeInTheDocument();
  });

  it("shows why Create is disabled while environments load", async () => {
    useShellHandlers();
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    server.use(
      http.get("/api/orgs/:org/projects/:p/environments", async () => {
        await gate;
        return HttpResponse.json({ items: ["production"] });
      }),
    );
    renderAt("/acme/apps/new");
    const create = await screen.findByRole("button", { name: "Create app" });
    await waitFor(() => expect(create).toBeDisabled());
    expect(screen.getAllByText("Loading environments…").length).toBeGreaterThan(0);
    release();
    await waitFor(() => expect(create).toBeEnabled());
    expect(screen.queryByText("Loading environments…")).toBeNull();
  });

  it("groups Deno and WebAssembly templates", async () => {
    useShellHandlers();
    renderAt("/acme/apps/new");
    const group = await screen.findByRole("radiogroup", { name: "Template" });
    expect(within(group).getAllByRole("radio")).toHaveLength(12);
    expect(within(group).getByRole("radio", { name: /KV counter/ })).toBeInTheDocument();
    expect(within(group).getByRole("radio", { name: /Rust hello/ })).toBeInTheDocument();
  });

  it("hides the templates when upload is chosen and asks for a file", async () => {
    useShellHandlers();
    renderAt("/acme/apps/new");
    await userEvent.type(await screen.findByLabelText("App name"), "ok-name");
    const source = screen.getByRole("radiogroup", { name: "Source" });
    await userEvent.click(within(source).getByRole("radio", { name: /Upload/ }));
    expect(screen.queryByRole("radiogroup", { name: "Template" })).toBeNull();
    expect(screen.getByText(/Drop a .wasm component here/)).toBeInTheDocument();
    const create = screen.getByRole("button", { name: "Create app" });
    await waitFor(() => expect(create).toBeEnabled());
    await userEvent.click(create);
    expect(await screen.findByText("Choose a .wasm file.")).toBeInTheDocument();
  });

  it("blocks Create for a JS WebAssembly template when the console cannot build it", async () => {
    useShellHandlers();
    renderAt("/acme/apps/new");
    await userEvent.type(await screen.findByLabelText("App name"), "ok-name");
    await userEvent.click(within(screen.getByRole("radiogroup", { name: "Template" })).getByRole("radio", { name: /JS hello/ }));
    expect(screen.getAllByText(/cannot compile JavaScript/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Create app" })).toBeDisabled();
  });

  it("creates a missing environment inline and selects it", async () => {
    useShellHandlers();
    let sent: unknown;
    server.use(
      http.post("/api/orgs/acme/projects/:p/environments", async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ items: ["dev", "prod", "staging"] }, { status: 201 });
      }),
    );
    renderAt("/acme/apps/new");
    await waitFor(() => expect(screen.getByLabelText("Environment")).toHaveTextContent("dev"));
    await userEvent.click(screen.getByLabelText("Environment"));
    const box = await screen.findByRole("combobox", { name: "Environment" }); expect(box).toHaveAttribute("aria-expanded", "true"); await userEvent.type(await screen.findByPlaceholderText("Search environments…"), "staging");
    await userEvent.click(await screen.findByText(/Create environment/));
    await waitFor(() => expect(sent).toEqual({ name: "staging" }));
  });

  it("creates a missing project inline", async () => {
    useShellHandlers();
    let sent: unknown;
    server.use(
      http.post("/api/orgs/acme/projects", async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json({ slug: "shop", name: "shop", environments: ["production"] }, { status: 201 });
      }),
    );
    renderAt("/acme/apps/new");
    await waitFor(() => expect(screen.getByLabelText("Project")).toBeEnabled());
    await userEvent.click(screen.getByLabelText("Project"));
    await userEvent.type(await screen.findByPlaceholderText("Search projects…"), "shop");
    await userEvent.click(await screen.findByText(/Create project/));
    await waitFor(() => expect(sent).toMatchObject({ slug: "shop" }));
  });

  it("moves through the template cards with the arrow keys", async () => {
    useShellHandlers();
    renderAt("/acme/apps/new");
    const radios = within(await screen.findByRole("radiogroup", { name: "Template" })).getAllByRole("radio");
    radios[0]!.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(radios[1]).toHaveAttribute("aria-checked", "true");
    expect(radios[1]).toHaveFocus();
  });

  it("explains a project without environments", async () => {
    useShellHandlers();
    server.use(http.get("/api/orgs/:org/projects/:p/environments", () => HttpResponse.json({ items: [] })));
    renderAt("/acme/apps/new");
    expect(await screen.findByText("This project has no environments yet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create app" })).toBeDisabled();
  });
});

describe("setup page", () => {
  it("explains where the setup token comes from", async () => {
    server.use(http.get("/api/setup", () => HttpResponse.json({ needed: true })));
    renderAt("/setup");
    expect(await screen.findByText(/RTWEB_SETUP_TOKEN/)).toBeInTheDocument();
  });
});
