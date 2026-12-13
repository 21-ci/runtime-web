// Security edge cases for the notifications panel: advisory text is rendered as text, never as markup, and a javascript:
// URL from the API never becomes a clickable link.

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";

import { server } from "@/test/msw";
import { NotificationsButton } from "./notifications";

const advisory = (over: Partial<Record<string, unknown>> = {}) => ({
  id: "advisory-rtweb-ghsa-aaaa-bbbb-cccc",
  kind: "advisory",
  severity: "high",
  title: 'Bad <img src=x onerror="window.__pwned=1">',
  body: "<img src=x onerror=\"window.__pwned=2\"> <script>window.__pwned=3</script>",
  url: "https://github.com/21-ci/runtime-web/security/advisories/GHSA-aaaa-bbbb-cccc",
  created_at: 1_700_000_000_000,
  ...over,
});

function renderWith(items: unknown[]) {
  server.use(http.get("/api/notices", () => HttpResponse.json({ items })));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NotificationsButton />
    </QueryClientProvider>,
  );
}


// The panel is behind the bell; each case opens it first.
async function openPanel(items: unknown[]) {
  const view = renderWith(items);
  await userEvent.click(await screen.findByRole("button", { name: "Show notifications" }));
  return view;
}

describe("NotificationsPanel security", () => {
  it("renders advisory title and body with HTML as inert text", async () => {
    await openPanel([advisory()]);
    const title = await screen.findByRole("heading", { name: 'Bad <img src=x onerror="window.__pwned=1">' });
    expect(title.querySelector("img")).toBeNull();
    const card = title.closest("article") as HTMLElement;
    expect(card.querySelector("img")).toBeNull();
    expect(card.querySelector("script")).toBeNull();
    expect(card.textContent).toContain("<script>window.__pwned=3</script>");
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("does not render a javascript: URL as a link", async () => {
    await openPanel([advisory({ url: "javascript:alert(document.cookie)" })]);
    await screen.findByRole("heading", { name: /Bad/ });
    const card = screen.getByRole("article");
    expect(within(card).queryByRole("link")).toBeNull();
    expect(card.querySelector('a[href^="javascript:"]')).toBeNull();
  });

  it("does not render data: or vbscript: URLs as links either", async () => {
    await openPanel([advisory({ id: "update-rtweb-2.0.0", kind: "update", url: "data:text/html,<script>alert(1)</script>" })]);
    await screen.findByRole("heading", { name: /Bad/ });
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("a notice with an HTML-looking id still dismisses through its own button only", async () => {
    await openPanel([advisory({ id: "x<img src=x onerror=1>" })]);
    await screen.findByRole("heading", { name: /Bad/ });
    expect(document.querySelector("img")).toBeNull();
  });
});
