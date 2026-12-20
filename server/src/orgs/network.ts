import type { Deps } from "../app.ts";
import { audit } from "../audit/audit.ts";
import { rtOf } from "../keys/keys.ts";
import { rt } from "../runtime/errors.ts";
import { parseTcpPorts } from "../runtime/tcp-ports.ts";
import type { Actor } from "./common.ts";
import type { Org } from "./orgs.ts";

function overridesOf(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export async function orgNetworkPlan(deps: Deps, org: Org) {
  const tenant = await rt(() => rtOf(deps).op().getTenant(org.tenantId));
  const ports = overridesOf(tenant.overrides).egress_tcp_ports;
  return { egress_tcp_ports: Array.isArray(ports) ? ports as number[] : null };
}

/** Call only behind requireAdmin: org admins cannot raise their tenant ceiling. */
export async function updateOrgNetworkPlan(deps: Deps, actor: Actor, org: Org, body: Record<string, unknown>) {
  const ports = body.egress_tcp_ports === null ? null : parseTcpPorts(body.egress_tcp_ports, "egress_tcp_ports");
  const op = rtOf(deps).op();
  const tenant = await rt(() => op.getTenant(org.tenantId));
  // Runtime replaces overrides wholesale and has no conditional tenant update. Read the latest
  // block here rather than trusting the browser with unrelated plan settings.
  const overrides = { ...overridesOf(tenant.overrides) };
  if (ports === null) delete overrides.egress_tcp_ports;
  else overrides.egress_tcp_ports = ports;
  await rt(() => op.updateTenant(org.tenantId, { overrides }));
  await audit(deps, { actor: { ...actor, asInstanceAdmin: true }, orgId: org.id, action: "org.plan.update", target: org.slug, detail: { egress_tcp_ports: ports } });
  return { egress_tcp_ports: ports };
}
