import { expect, test } from "@playwright/test";

for (const width of [375, 1280]) {
  test(`operator limits and disables an engine at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const engines = [
      { engine: "deno", available: true, enabled: true, cpu_cores: null as number | null, state: "active", inflight: 2, updated_at: null },
      { engine: "wasm", available: false, enabled: true, cpu_cores: null, state: "disabled", inflight: 0, updated_at: null },
    ];
    const writes: unknown[] = [];
    const unexpected: string[] = [];
    await page.route("**/api/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      let body: unknown;
      if (path === "/api/me") body = { user: { id: "usr_operator", email: "operator@example.test", name: "Operator", instance_admin: true, must_change_password: false, disabled: false, totp_enabled: false, created_at: 1700000000000 }, csrf: "test-csrf-placeholder", orgs: [], policy: { require_2fa: false, password_login_disabled: false }, mfa_enrollment_required: false };
      else if (path === "/api/setup") body = { needed: false };
      else if (path === "/api/orgs") body = { items: [] };
      else if (path === "/api/notices") body = { items: [] };
      else if (path === "/api/branding/theme.css") {
        await route.fulfill({ status: 200, headers: { "content-type": "text/css; charset=utf-8" }, body: "/* fixture */\n" });
        return;
      } else if (path === "/api/branding") body = { product_name: "", accent: "", accent_adjusted: false, palette: null, logo_light_url: null, logo_dark_url: null, icon_url: null, login_headline: "", login_subtitle: "", support_url: "", support_email: "", hide_powered_by: false, radius: "default", tint: "neutral", etag: "fixture" };
      else if (path === "/api/admin/updates") body = { enabled: true, checked_at: null, items: [] };
      else if (path === "/api/runtime") body = { connected: true, url: "http://127.0.0.1:7700", version: "1.0.0", status: "ok", mode: "embedded" };
      else if (path === "/api/admin/node/engines") body = { host_cores: 4, engines };
      else if (path === "/api/admin/node/engines/deno" && request.method() === "PUT") {
        const payload = request.postDataJSON();
        writes.push(payload);
        if ("cpu_cores" in payload) engines[0].cpu_cores = payload.cpu_cores;
        if ("enabled" in payload) engines[0].enabled = payload.enabled;
        engines[0].state = engines[0].enabled && engines[0].cpu_cores !== 0 ? "active" : "draining";
        body = engines[0];
      } else {
        unexpected.push(`${request.method()} ${path}`);
        await route.fulfill({ status: 501, json: { error: { code: "unhandled_fixture", message: path } } });
        return;
      }
      await route.fulfill({ json: body });
    });

    await page.goto("/admin/runtime");
    const welcome = page.getByRole("dialog", { name: "Welcome to the console" });
    await expect(welcome).toBeVisible();
    await welcome.getByRole("button", { name: "Skip for now" }).click();
    await expect(welcome).not.toBeVisible();
    const deno = page.getByRole("group", { name: "Deno" });
    const wasm = page.getByRole("group", { name: "WebAssembly" });
    await expect(wasm.getByText("Not built into this node")).toBeVisible();
    await expect(wasm.getByRole("switch")).toBeDisabled();
    const limit = deno.getByRole("spinbutton");
    const accept = deno.getByRole("switch");
    const noLimit = deno.getByRole("checkbox", { name: "No limit" });
    const save = deno.getByRole("button", { name: "Save limit" });
    const dialog = page.getByRole("alertdialog");
    // Initial: unlimited, accepting work, active.
    await expect(noLimit).toBeChecked();
    await expect(limit).toBeDisabled();
    await expect(limit).toHaveValue("");
    await expect(accept).toBeChecked();
    await expect(deno.getByText("Active")).toBeVisible();
    // Save 1.5.
    await noLimit.uncheck();
    await expect(limit).toBeEnabled();
    await limit.fill("1.5");
    await save.click();
    await expect(deno.getByText("Limit saved")).toBeVisible();
    await expect(noLimit).not.toBeChecked();
    await expect(limit).toHaveValue("1.5");
    await expect(accept).toBeChecked();
    expect(writes).toEqual([{ cpu_cores: 1.5 }]);
    // Zero then Cancel: nothing written, switch still on, server still 1.5, draft kept unsaved.
    await limit.fill("0");
    await save.click();
    await expect(dialog).toContainText("2 tasks in flight");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).not.toBeVisible();
    expect(writes).toEqual([{ cpu_cores: 1.5 }]);
    await expect(accept).toBeChecked();
    await expect(limit).toHaveValue("0");
    await expect(deno.getByText("Active")).toBeVisible();
    await page.screenshot({ path: `/tmp/21c-engines-cancel-${width}.png`, fullPage: true });
    // Zero then confirm: written, engine draining, switch (enabled) unchanged.
    await save.click();
    await dialog.getByRole("button", { name: "Disable engine" }).click();
    await expect(dialog).not.toBeVisible();
    await expect(deno.getByText("Draining")).toBeVisible();
    await expect(limit).toHaveValue("0");
    await expect(accept).toBeChecked();
    expect(writes).toEqual([{ cpu_cores: 1.5 }, { cpu_cores: 0 }]);
    // Back to 2.
    await limit.fill("2");
    await save.click();
    await expect(deno.getByText("Active")).toBeVisible();
    await expect(limit).toHaveValue("2");
    // Switch off: confirm, then off; limit untouched.
    const acceptEl = await accept.elementHandle();
    if (!acceptEl) throw new Error("accept switch not found");
    await accept.click();
    await expect(dialog).toBeVisible();
    // The modal hides the switch from role queries: read the held element, not applied until confirmed.
    expect(await acceptEl.isChecked()).toBe(true);
    expect(writes).toEqual([{ cpu_cores: 1.5 }, { cpu_cores: 0 }, { cpu_cores: 2 }]);
    await dialog.getByRole("button", { name: "Disable engine" }).click();
    await expect(dialog).not.toBeVisible();
    await expect(accept).not.toBeChecked();
    await expect(limit).toHaveValue("2");
    await expect(deno.getByText("Draining")).toBeVisible();
    await page.screenshot({ path: `/tmp/21c-engines-off-${width}.png`, fullPage: true });
    // Switch on: no dialog.
    await accept.click();
    await expect(accept).toBeChecked();
    await expect(dialog).toHaveCount(0);
    await expect(deno.getByText("Active")).toBeVisible();
    expect(writes).toEqual([{ cpu_cores: 1.5 }, { cpu_cores: 0 }, { cpu_cores: 2 }, { enabled: false }, { enabled: true }]);
    // Reload: server state shown, not the old drafts.
    await page.reload();
    const again = page.getByRole("group", { name: "Deno" });
    await expect(again.getByRole("spinbutton")).toHaveValue("2");
    await expect(again.getByRole("checkbox", { name: "No limit" })).not.toBeChecked();
    await expect(again.getByRole("switch")).toBeChecked();
    await expect(again.getByText("Active")).toBeVisible();
    await expect(page.getByRole("group", { name: "WebAssembly" }).getByRole("switch")).toBeDisabled();
    await page.screenshot({ path: `/tmp/21c-engines-${width}.png`, fullPage: true });
    expect(unexpected).toEqual([]);
  });
}
