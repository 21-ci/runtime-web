// Self-service security changes leave an instance-wide audit row with the caller as actor and target.
import { describe, expect, it } from "vitest";
import { codeFor, enableTotp, PW, setupAdmin, signIn, testApp } from "./helpers.ts";

describe("self-service security audit", () => {
  it("records password, session, 2FA and recovery-code changes", async () => {
    const app = testApp();
    const c = await setupAdmin(app);
    // two more sessions: one revoked alone, one by revoke-others
    await signIn(app, "admin@example.com");
    await signIn(app, "admin@example.com");
    const db = app.deps.storage.db;
    const uid = (await db.first<{ id: string }>("SELECT id FROM users"))?.id;
    const rows = async () =>
      (await db.all<{ action: string; actor_id: string; target: string; org_id: string | null }>("SELECT action, actor_id, target, org_id FROM audit WHERE action LIKE 'me.%' ORDER BY rowid"));

    const { url } = await enableTotp(app, c);
    expect((await c.call("POST", "/api/me/recovery-codes", { password: PW })).status).toBe(200);
    const sessions = ((await (await c.call("GET", "/api/me/sessions")).json()) as { items: { id: string; current: boolean }[] }).items;
    const otherId = sessions.find((x) => !x.current)?.id as string;
    expect((await c.call("DELETE", `/api/me/sessions/${otherId}`)).status).toBe(204);
    expect((await c.call("POST", "/api/me/sessions/revoke-others")).status).toBe(200);
    expect((await c.call("POST", "/api/me/totp/disable", { password: PW, code: await codeFor(app, url) })).status).toBe(204);
    expect((await c.call("PUT", "/api/me/password", { current_password: PW, new_password: "another long password" })).status).toBe(204);
    // refused changes are not recorded
    expect((await c.call("POST", "/api/me/recovery-codes", { password: "nope" })).status).toBe(401);

    const got = await rows();
    expect(got.map((r) => r.action)).toEqual([
      "me.totp_enable",
      "me.recovery_codes_regenerate",
      "me.session_revoke",
      "me.sessions_revoke_others",
      "me.totp_disable",
      "me.password_change",
    ]);
    for (const r of got) expect(r).toMatchObject({ actor_id: uid, target: uid, org_id: null });
  });
});
