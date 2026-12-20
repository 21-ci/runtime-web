import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "@/test/msw";
import { TelegramSettings } from "./telegram-settings";

const cfg = { has_token: true, chat_id: "-100123", events: { security: true, updates: true, load: false }, load: { cpu_pct: 70, mem_pct: 85, minutes: 5, cooldown_minutes: 60 } };

function wrap() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TelegramSettings />
    </QueryClientProvider>,
  );
}

describe("TelegramSettings", () => {
  it("shows that a token is set without any value, and saves without resending it", async () => {
    let body: Record<string, unknown> | null = null;
    server.use(
      http.get("/api/admin/telegram", () => HttpResponse.json(cfg)),
      http.put("/api/admin/telegram", async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(cfg);
      }),
    );
    wrap();
    const token = await screen.findByLabelText("Bot API token");
    expect(token).toHaveValue("");
    expect(screen.getByText("Set")).toBeInTheDocument();
    const cpu = screen.getByLabelText("CPU %");
    expect(cpu).toHaveValue(70);
    await userEvent.clear(cpu);
    await userEvent.type(cpu, "90");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(body).not.toBeNull());
    expect(body).toMatchObject({ chat_id: "-100123", load: { cpu_pct: 90, minutes: 5 }, events: { load: false } });
    expect(body).not.toHaveProperty("bot_token");
  });

  it("sends the test message", async () => {
    let hit = false;
    server.use(
      http.get("/api/admin/telegram", () => HttpResponse.json(cfg)),
      http.post("/api/admin/telegram/test", () => {
        hit = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    wrap();
    await userEvent.click(await screen.findByRole("button", { name: "Send test message" }));
    await waitFor(() => expect(hit).toBe(true));
  });
});
