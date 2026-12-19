import { expect, test } from "@playwright/test";
import type { Notice } from "../web/src/lib/notices-api";

const notices: { items: Notice[] } = { items: [] };

for (const width of [375, 1280]) {
  test(`operator enables an allowlisted ingress instance at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    let generation = 7;
    let enabled = false;
    const writes: unknown[] = [];
    const unexpected: string[] = [];
    const ingress = () => ({
      generation,
      instances: [{ node_id: "node-bravo", address: "192.0.2.12", enabled }],
      targets: [{ name: "edge-primary", applied_generation: generation, phase: "applied", error: null }],
      history: [{ at_ms: 1700000000000, reason: enabled ? "Instance enabled" : "Allowlist configured" }],
    });
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      let body: unknown;
      if (path === "/api/me") {
        body = { user: { id: "usr_operator", email: "operator@example.test", name: "Operator", instance_admin: true, must_change_password: false, disabled: false, totp_enabled: false, created_at: 1700000000000 }, csrf: "test-csrf-placeholder", orgs: [], policy: { require_2fa: false, password_login_disabled: false }, mfa_enrollment_required: false };
      } else if (path === "/api/setup") body = { needed: false };
      else if (path === "/api/orgs") body = { items: [] };
      else if (path === "/api/notices" && request.method() === "GET") body = notices;
      else if (path === "/api/branding/theme.css" && request.method() === "GET") {
        await route.fulfill({
          status: 200,
          headers: { "content-type": "text/css; charset=utf-8", "cache-control": "no-cache", etag: "\"fixture\"" },
          body: "/* Runtime Web branding */\n",
        });
        return;
      }
      else if (path === "/api/branding") body = { product_name: "", accent: "", accent_adjusted: false, palette: null, logo_light_url: null, logo_dark_url: null, icon_url: null, login_headline: "", login_subtitle: "", support_url: "", support_email: "", hide_powered_by: false, radius: "default", tint: "neutral", etag: "fixture" };
      else if (path === "/api/admin/updates") body = { enabled: true, checked_at: null, items: [] };
      else if (path === "/api/admin/cluster") body = { mode: "single", cluster_id: null, name: null, node_id: "node-bravo", leader_id: null, term: 0, epoch: 0, has_quorum: false, voters: 0, warning: null, protocol_version: 1, settings: { expose_heartbeat: false, heartbeat_ms: 500, election_timeout_ms: 4000, auto_failover: true, auto_failback: false } };
      else if (path === "/api/admin/cluster/ingress") {
        if (request.method() === "PUT") {
          const payload = request.postDataJSON();
          writes.push(payload);
          expect(payload).toEqual({ node_id: "node-bravo", enabled: true, generation: 7 });
          expect(request.headers()["x-csrf-token"]).toBe("test-csrf-placeholder");
          enabled = true;
          generation = 8;
        }
        body = ingress();
      } else if (path === "/api/admin/cluster/performance") body = { pressure: "normal", services: [{ service_id: "demo-app", ready: 1, target: 2, queued: 3, running: 1, reason: "Warming replica" }], history: [] };
      else {
        unexpected.push(`${request.method()} ${path}`);
        await route.fulfill({ status: 501, json: { error: { code: "unhandled_fixture", message: `Unhandled fixture: ${path}` } } });
        return;
      }
      await route.fulfill({ json: body });
    });

    await page.goto("/admin/cluster");
    const welcome = page.getByRole("dialog", { name: "Welcome to the console" });
    await expect(welcome).toBeVisible();
    await welcome.getByRole("button", { name: "Skip for now" }).click();
    await expect(welcome).not.toBeVisible();
    await expect(page.getByRole("heading", { name: "Cluster", exact: true })).toBeVisible();
    const panel = page.getByRole("region", { name: "HAProxy instances" });
    await expect(panel.getByText("Generation 7", { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "Add instance" }).click();
    const dialog = page.getByRole("dialog", { name: "Add instance" });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("textbox")).toHaveCount(0);
    const selector = dialog.getByRole("combobox", { name: "Configured node" });
    await selector.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("option")).toHaveCount(1);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(selector).toContainText("node-bravo");
    await page.screenshot({ path: `/tmp/21c-admin-dialog-${width}.png`, fullPage: true });
    await dialog.getByRole("button", { name: "Enable instance" }).click();
    await expect(dialog).not.toBeVisible();
    await expect(panel.getByText("Generation 8", { exact: true })).toBeVisible();
    await expect(panel.getByText("Enabled", { exact: true })).toBeVisible();
    await expect(panel.getByText("Applied generation 8", { exact: true })).toBeVisible();
    expect(writes).toEqual([{ node_id: "node-bravo", enabled: true, generation: 7 }]);
    await panel.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `/tmp/21c-admin-${width}.png`, fullPage: true });
    await page.reload();
    await expect(page.getByRole("region", { name: "HAProxy instances" }).getByText("Enabled", { exact: true })).toBeVisible();
    await expect(page.getByRole("region", { name: "HAProxy instances" }).getByRole("button", { name: "Add instance" })).toBeDisabled();
    expect(unexpected).toEqual([]);
  });
}
