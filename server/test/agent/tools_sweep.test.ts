import { describe, expect, it } from "vitest";
import { createApp, world } from "../apps/helpers.ts";

const ORG = "/api/orgs/acme/agent";
type Call = { name: string; args: unknown };

async function run(calls: Call[]) {
  let first = true;
  const fetchLlm: typeof fetch = async (input) => {
    const u = new URL(String(input));
    if (u.hostname === "cloudflare-dns.com") {
      const v6 = u.searchParams.get("type") === "AAAA";
      return Response.json({ Status: 0, Answer: v6 ? [] : [{ type: 1, data: "93.184.216.34" }] });
    }
    const message = first
      ? { content: null, tool_calls: calls.map((t, i) => ({ id: `c${i}`, type: "function", function: { name: t.name, arguments: JSON.stringify(t.args) } })) }
      : { content: "ok" };
    first = false;
    return Response.json({ choices: [{ message }] });
  };
  const w = await world({ fetch: fetchLlm });
  const owner = await w.user("owner@example.com", "owner");
  await createApp(owner);
  await owner.call("PUT", `${ORG}/config`, { base_url: "https://llm.example.com/v1", model: "m", api_key: "k", approval_mode: "auto" });
  const res = await owner.call("POST", `${ORG}/chat`, { message: "go" });
  const out = (await res.json()) as { messages: { role: string; tool?: string; content: string }[] };
  return { w, owner, tools: out.messages.filter((m) => m.role === "tool") };
}

describe("agent tool sweep (auto mode, executed under the caller)", () => {
  it("executes project, app, env and domain tools with real effects", async () => {
    const r = await run([
      { name: "create_project", args: { slug: "proj2", name: "Two", environments: ["production"] } },
      { name: "list_projects", args: {} },
      { name: "get_project", args: { project: "proj2" } },
      { name: "update_project", args: { project: "proj2", name: "Renamed" } },
      { name: "get_app", args: { app: "hello" } },
      { name: "update_app", args: { app: "hello", patch: { name: "Hello Renamed" } } },
      { name: "set_env_vars", args: { app: "hello", set: { FOO: "bar" } } },
      { name: "list_env_vars", args: { app: "hello" } },
      { name: "list_deployments", args: { app: "hello" } },
      { name: "get_logs", args: { app: "hello" } },
      { name: "list_domains", args: { app: "hello" } },
      { name: "add_domain", args: { app: "hello", host: "hello.example.org" } },
      { name: "remove_domain", args: { app: "hello", host: "hello.example.org" } },
      { name: "get_git_link", args: { app: "hello" } },
      { name: "unlink_git", args: { app: "hello" } },
      { name: "delete_project", args: { project: "proj2" } },
      { name: "delete_app", args: { app: "hello" } },
      { name: "nope_tool", args: {} },
      { name: "get_project", args: {} },
      { name: "get_app", args: { app: "Bad Slug!" } },
    ]);
    expect(r.tools).toHaveLength(20);
    const by = (n: string, i = 0) => r.tools.filter((t) => t.tool === n)[i]?.content ?? "";
    expect(by("create_project")).toContain("proj2");
    expect(by("list_projects")).toContain("proj2");
    expect(by("update_project")).toContain("Renamed");
    expect(by("update_app")).toContain("Hello Renamed");
    expect(by("list_env_vars")).toContain("FOO");
    expect(by("delete_project")).toContain("deleted");
    expect(by("delete_app")).not.toContain("failed");
    expect((await r.owner.call("GET", "/api/orgs/acme/apps/hello")).status).toBe(404);
    expect((await r.owner.call("GET", "/api/orgs/acme/projects/proj2")).status).toBe(404);
    expect(by("get_project", 1)).toMatch(/failed|required/);
    expect(by("get_app", 1)).toMatch(/failed|pattern/);
  });
});
