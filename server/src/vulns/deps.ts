// The component list of an App's live version, as the runtime derives it from the stored bundle.

import type { Scoped, RtDependency } from "../runtime/client.ts";
import { rt } from "../runtime/errors.ts";

export type Dep = RtDependency;

export const depKey = (d: Pick<Dep, "name" | "version">) => `${d.name}@${d.version}`;

/** The runtime lists a module once per resolved version; drop repeats and cap what a bundle can make us store. */
const MAX_DEPS = 2000;

export async function fetchDeps(cli: Scoped, serviceId: string, version: number): Promise<Dep[]> {
  const { items } = await rt(() => cli.versionDependencies(serviceId, version));
  const seen = new Set<string>();
  const out: Dep[] = [];
  for (const d of Array.isArray(items) ? items : []) {
    if (!d || typeof d.name !== "string" || (d.ecosystem !== "npm" && d.ecosystem !== "jsr" && d.ecosystem !== "url")) continue;
    const dep: Dep = {
      name: d.name,
      version: typeof d.version === "string" ? d.version : "",
      ecosystem: d.ecosystem,
      direct: d.direct === true,
      parents: Array.isArray(d.parents) ? d.parents.filter((p): p is string => typeof p === "string").slice(0, 50) : [],
      ...(typeof d.integrity === "string" ? { integrity: d.integrity } : {}),
    };
    const k = `${dep.ecosystem}:${depKey(dep)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(dep);
    if (out.length >= MAX_DEPS) break;
  }
  return out;
}
