import { describe, expect, it } from "vitest";
import { createApp, world } from "../apps/helpers.ts";
import { FakeGitHost, GIT, SHA_NEW, TOKEN, delivery } from "../git/helpers.ts";

const ORG = "/api/orgs/acme/agent";

describe("agent trigger_deploy on a Git-linked App", () => {
  it("deploys the linked branch head without an archive url", async () => {
    const host = new FakeGitHost();
    let scripted = 0;
    const fetchAll: typeof fetch = async (input, init) => {
      if (new URL(String(input)).hostname === "llm.example.com") {
        const reply = scripted++ === 0
          ? { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "trigger_deploy", arguments: JSON.stringify({ app: "hello" }) } }] }
          : { content: "Deployed." };
        return Response.json({ choices: [{ message: reply }] });
      }
      return host.fetch(input, init);
    };
    host.dns["llm.example.com"] = ["93.184.216.34"];
    const w = await world({ fetch: fetchAll });
    const owner = await w.user("owner@example.com", "owner");
    await createApp(owner);
    expect((await owner.call("POST", GIT, { provider: "github", base_url: "https://github.com", repo: "acme/hello", branch: "main", token: TOKEN })).status).toBe(201);
    expect((await owner.call("PUT", `${ORG}/config`, { base_url: "https://llm.example.com/v1", model: "m", api_key: "k", approval_mode: "auto" })).status).toBe(200);
    const res = await owner.call("POST", `${ORG}/chat`, { message: "deploy hello" });
    const out = (await res.json()) as { messages: { role: string; content: string }[] };
    const tool = out.messages.find((m) => m.role === "tool")?.content ?? "";
    expect(tool).toContain(SHA_NEW);
    const row = await delivery(w, SHA_NEW);
    expect(row).toMatchObject({ state: "building", head_sha: SHA_NEW });
    expect(row?.version).not.toBeNull();
  });
});
