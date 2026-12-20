// Every mutating route either records an audit action (named here, and present in src/)
// or is listed as deliberately not audited with a reason. A new route fails this test
// until it is classified.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { testApp } from "../harness.ts";

const AUDITED: Record<string, string[]> = {
  "POST /api/orgs/:org/members": ["member.add"],
  "PATCH /api/orgs/:org/members/:user": ["member.role"],
  "DELETE /api/orgs/:org/members/:user": ["member.remove"],
  "PUT /api/orgs/:org/members/:user/grants/:project": ["grant.set"],
  "DELETE /api/orgs/:org/members/:user/grants/:project": ["grant.remove"],
  "POST /api/admin/users": ["user.create"],
  "PATCH /api/admin/users/:id": ["user.update"],
  "DELETE /api/admin/users/:id": ["user.delete"],
  "POST /api/admin/users/:id/reset-password": ["user.reset_password"],
  "DELETE /api/admin/users/:id/totp": ["user.reset_totp"],
  "POST /api/admin/orgs": ["org.create"],
  "PATCH /api/admin/orgs/:org": ["org.rename"],
  "DELETE /api/admin/orgs/:org": ["org.delete"],
  "POST /api/orgs/:org/invites": ["invite.create"],
  "DELETE /api/orgs/:org/invites/:id": ["invite.revoke"],
  "POST /api/admin/invites": ["invite.create"],
  "DELETE /api/admin/invites/:id": ["invite.revoke"],
  "POST /api/invites/accept/:token": ["invite.accept"],
  "POST /api/orgs/:org/tokens": ["token.create"],
  "DELETE /api/orgs/:org/tokens/:id": ["token.revoke"],
  "POST /api/orgs/:org/default-key/rotate": ["defaultkey.rotate"],
  "POST /api/orgs/:org/projects": ["project.create"],
  "PATCH /api/orgs/:org/projects/:p": ["project.update"],
  "DELETE /api/orgs/:org/projects/:p": ["project.delete"],
  "PUT /api/admin/node/config": ["node.config.update"],
  "PUT /api/admin/node/engines/:engine": ["node.engine.update"],
  "POST /api/admin/node/drain": ["node.drain"],
  "POST /api/admin/backups": ["node.backup.create"],
  "POST /api/admin/cluster": ["cluster.create"],
  "POST /api/admin/cluster/join": ["cluster.join"],
  "POST /api/admin/cluster/leave": ["cluster.leave"],
  "PUT /api/admin/cluster/nodes/:id": ["cluster.node.update"],
  "DELETE /api/admin/cluster/nodes/:id": ["cluster.node.remove"],
  "POST /api/admin/cluster/join-tokens": ["cluster.token.issue"],
  "PUT /api/admin/cluster/settings": ["cluster.settings.update"],
  "POST /api/admin/cluster/leader/transfer": ["cluster.leader.transfer"],
  "POST /api/admin/cluster/promote": ["cluster.promote"],
  "PUT /api/admin/cluster/ingress": ["cluster.ingress.update"],
  "POST /api/admin/services/:id/cluster/migrations": ["app.migration.start", "app.migration.check"],
  "POST /api/admin/services/:id/cluster/migrations/:mid/abort": ["app.migration.abort"],
  "POST /api/admin/services/:id/cluster/migrations/:mid/rollback": ["app.migration.rollback"],
  "PUT /api/admin/services/:id/placement": ["app.placement.update"],
  "POST /api/orgs/:org/projects/:p/environments": ["project.environment.add"],
  "POST /mcp": ["mcp.tool.call"],
  "POST /api/orgs/:org/apps": ["app.create"],
  "PATCH /api/orgs/:org/apps/:app": ["app.update"],
  "DELETE /api/orgs/:org/apps/:app": ["app.delete"],
  "PUT /api/orgs/:org/apps/:app/files": ["app.save"],
  "PUT /api/orgs/:org/apps/:app/live": ["app.live"],
  "POST /api/orgs/:org/apps/:app/data/query": ["app.data.query"],
  "POST /api/orgs/:org/apps/import": ["app.import"],
  "POST /api/orgs/:org/apps/:app/bundle": ["app.bundle"],
  "DELETE /api/orgs/:org/apps/:app/previews/:pr": ["preview.delete"],
  "POST /api/orgs/:org/apps/:app/previews/:pr/approve": ["preview.approve"],
  "PUT /api/orgs/:org/apps/:app/preview-env": ["preview.env"],
  "POST /api/orgs/:org/apps/:app/versions/:v/rebuild": ["app.rebuild"],
  "POST /api/orgs/:org/apps/wasm": ["app.create"],
  "POST /api/orgs/:org/apps/:app/branches": ["app.branch.create"],
  // A dry run writes nothing and is deliberately not audited.
  "POST /api/orgs/:org/apps/:app/switch": ["app.switch"],
  "POST /api/orgs/:org/apps/:app/switches/:id/rollback": ["app.rollback"],
  "POST /api/orgs/:org/apps/:app/git": ["git.link.create"],
  "PATCH /api/orgs/:org/apps/:app/git": ["git.link.update"],
  "DELETE /api/orgs/:org/apps/:app/git": ["git.link.delete"],
  "PUT /api/orgs/:org/apps/:app/git/rules": ["git.rules.update"],
  "POST /api/orgs/:org/apps/:app/deploys": ["app.deploy"],
  ...Object.fromEntries(["/api/orgs/:org/alerts", "/api/admin/alerts"].flatMap((b) => [
    [`POST ${b}/channels`, ["alert.channel.create"]],
    [`PATCH ${b}/channels/:id`, ["alert.channel.update"]],
    [`DELETE ${b}/channels/:id`, ["alert.channel.delete"]],
    [`POST ${b}/channels/:id/test`, ["alert.channel.test"]],
    [`POST ${b}/rules`, ["alert.rule.create"]],
    [`PATCH ${b}/rules/:id`, ["alert.rule.update"]],
    [`DELETE ${b}/rules/:id`, ["alert.rule.delete"]],
  ])),
  "PUT /api/orgs/:org/apps/:app/env": ["app.env"],
  "PATCH /api/orgs/:org/apps/:app/env": ["app.env"],
  "PUT /api/orgs/:org/apps/:app/secrets/:name": ["app.secret.set"],
  "DELETE /api/orgs/:org/apps/:app/secrets/:name": ["app.secret.delete"],
  "PUT /api/orgs/:org/apps/:app/secrets/:name/ref": ["app.secret.ref_set"],
  "DELETE /api/orgs/:org/apps/:app/secrets/:name/ref": ["app.secret.ref_delete"],
  "POST /api/orgs/:org/apps/:app/secrets/sync": ["app.secret.sync"],
  "PUT /api/orgs/:org/apps/:app/data-events": ["app.data_events.set"],
  "DELETE /api/orgs/:org/apps/:app/data-events": ["app.data_events.delete"],
  "POST /api/orgs/:org/apps/:app/schedules": ["app.schedule.create"],
  "PATCH /api/orgs/:org/apps/:app/schedules/:id": ["app.schedule.update"],
  "DELETE /api/orgs/:org/apps/:app/schedules/:id": ["app.schedule.delete"],
  "POST /api/orgs/:org/apps/:app/queue": ["app.queue.send"],
  "DELETE /api/orgs/:org/apps/:app/dlq": ["app.dlq.purge"],
  "POST /api/orgs/:org/apps/:app/dlq/redrive": ["app.dlq.redrive"],
  "POST /api/orgs/:org/apps/:app/domains": ["domain.add"],
  "POST /api/orgs/:org/apps/:app/domains/:id/verify": ["domain.verify"],
  "DELETE /api/orgs/:org/apps/:app/domains/:id": ["domain.remove"],
  "PUT /api/orgs/:org/agent/config": ["agent.config"],
  "POST /api/orgs/:org/agent/actions/:id/approve": ["agent.action.execute"],
  "POST /api/orgs/:org/agent/actions/:id/reject": ["agent.action.reject"],
  "PUT /api/admin/github-app": ["github_app.update"],
  "PUT /api/admin/telegram": ["telegram.update"],
  "PUT /api/runtime": ["runtime.connect"],
  "DELETE /api/runtime": ["runtime.disconnect"],
  "PUT /api/admin/settings": ["settings.update"],
  "PUT /api/admin/updates": ["updates.configure"],
  "POST /api/admin/updates/apply": ["updates.apply"],
  "POST /api/orgs/:org/projects/:project/apps/:app/dependencies/scan": ["vulns.scan"],
  "POST /api/orgs/:org/projects/:project/apps/:app/vulns/:osv_id/ack": ["vulns.ack"],
  "DELETE /api/orgs/:org/projects/:project/apps/:app/vulns/:osv_id/ack": ["vulns.unack"],
  "PUT /api/orgs/:org/projects/:project/apps/:app/vuln-policy": ["vulns.policy"],
  "PUT /api/admin/branding": ["branding.update"],
  "DELETE /api/admin/branding": ["branding.reset"],
  "PUT /api/admin/branding/assets/:kind": ["branding.asset_update"],
  "DELETE /api/admin/branding/assets/:kind": ["branding.asset_delete"],
  "POST /api/orgs/:org/security/rescan": ["vulns.scan"],
  "POST /api/orgs/:org/mcp/connections": ["mcp.create"],
  "DELETE /api/orgs/:org/mcp/connections/:id": ["mcp.delete"],
  "POST /api/orgs/:org/mcp/connections/:id/authorize": ["mcp.authorize"],
  "POST /api/orgs/:org/mcp/connections/:id/disconnect": ["mcp.disconnect"],
  // Setup's first org is audited by createOrg.
  "POST /api/setup": ["org.create"],
};

/** Mutating routes that write no audit row, and why. */
const NOT_AUDITED: Record<string, string> = {
  "POST /api/orgs/:org/apps/:app/live/dry-run": "runs migrations on a copy and changes nothing",
  "POST /api/orgs/:org/apps/:app/preview": "one anonymous GET any visitor could make; changes nothing in the console",
  "POST /api/notices/:id/dismiss": "per-user UI state; no shared data changes",
  "POST /api/admin/updates/check": "reads public release lists; changes no setting",
  "POST /api/admin/telegram/test": "sends one message and changes no setting",
  "POST /api/orgs/:org/notify/telegram": "relays one rate-limited message for an org token and changes no console state",
  "POST /api/orgs/:org/github/connect": "only mints a one-time state; the binding GitHub's redirect creates is audited as github.installation.connect",
  "POST /api/hooks/git/:hook": "unauthenticated hint from a Git host; git_deliveries is the record",
  "POST /api/orgs/:org/agent/chat": "a turn changes nothing itself; each write it runs is audited as agent.action.execute",
  "POST /api/auth/login": "session lifecycle; sessions table is the record",
  "POST /api/auth/mfa": "session lifecycle",
  "POST /api/auth/logout": "session lifecycle",
  "PUT /api/me/password": "self-service on own account; no org scope",
  "POST /api/me/sessions/revoke-others": "self-service session management",
  "DELETE /api/me/sessions/:id": "self-service session management",
  "POST /api/me/totp/enroll": "self-service 2FA",
  "POST /api/me/totp/confirm": "self-service 2FA",
  "POST /api/me/totp/disable": "self-service 2FA",
  "POST /api/me/recovery-codes": "self-service 2FA",
  "POST /api/me/oauth/:provider/link": "starts an OAuth redirect; no state change yet",
  "PUT /api/me/avatar": "self-service profile picture; no org scope",
  "DELETE /api/me/avatar": "self-service profile picture; no org scope",
  "PUT /api/orgs/:org/apps/:app/icon": "cosmetic sidebar glyph; no behavior or data changes",
  "DELETE /api/orgs/:org/apps/:app/icon": "cosmetic sidebar glyph; no behavior or data changes",
  "POST /api/orgs/:org/mcp/connections/:id/test": "calls the remote server's tool list and changes no stored state",
  "PUT /api/internal/assets/:id/:part": "internal asset upload chunks; the deploy that uses them is audited",
};

function sources(dir: string): string {
  let out = "";
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out += sources(p);
    else if (p.endsWith(".ts")) out += readFileSync(p, "utf8");
  }
  return out;
}

describe("audit coverage of mutating routes", () => {
  const routes = testApp({ spa: { assets: {} } })
    .routes()
    .filter((r) => r.method !== "GET" && r.method !== "HEAD")
    .map((r) => `${r.method} ${r.pattern}`);
  const src = sources(new URL("../../src", import.meta.url).pathname);

  it("every mutating route is classified", () => {
    const unclassified = routes.filter((k) => !(k in AUDITED) && !(k in NOT_AUDITED));
    expect(unclassified).toEqual([]);
  });

  it("the lists name only registered routes", () => {
    const stale = [...Object.keys(AUDITED), ...Object.keys(NOT_AUDITED)].filter((k) => !routes.includes(k));
    expect(stale).toEqual([]);
  });

  it("every audited action is recorded somewhere in src/", () => {
    const missing = Object.values(AUDITED).flat().filter((a) => !src.includes(`"${a}"`));
    expect(missing).toEqual([]);
  });
});
