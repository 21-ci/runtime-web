import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useAppView } from "@/components/features/app-header/hooks";
import { api } from "@/lib/api";

export type Severity = "low" | "medium" | "high" | "critical";
export type LockLevel = "low" | "medium" | "high";

export type Finding = {
  id: string;
  aliases?: string[];
  severity: Severity;
  summary: string;
  fixed_in?: string;
  url?: string;
  acknowledged: { by: string; at: string; until?: string } | null;
};

export type Dependency = {
  name: string;
  version: string;
  ecosystem: "npm" | "jsr" | "url";
  direct: boolean;
  parents: string[];
  findings: Finding[];
};

export type VulnPolicy = { lock_enabled: boolean; level: LockLevel };

export type DependenciesView = {
  scanned_at?: string | null;
  items: Dependency[];
  policy: VulnPolicy;
};

export const SEVERITY_RANK: Record<Severity, number> = { low: 1, medium: 2, high: 3, critical: 4 };

const base = (org: string, project: string, app: string) =>
  `/orgs/${encodeURIComponent(org)}/projects/${encodeURIComponent(project)}/apps/${encodeURIComponent(app)}`;

// useProject resolves the app's project slug, which the scoped API paths need.
function useProject(org: string, app: string) {
  return useAppView(org, app).data?.project ?? "";
}
const key = (org: string, app: string) => ["dependencies", org, app];

export function useDependencies(org: string, app: string) {
  const project = useProject(org, app);
  return useQuery({ queryKey: key(org, app), enabled: project !== "", queryFn: () => api.get<DependenciesView>(`${base(org, project, app)}/dependencies`) });
}

export function useRescan(org: string, app: string) {
  const project = useProject(org, app);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(`${base(org, project, app)}/dependencies/scan`),
    onSuccess: () => qc.invalidateQueries({ queryKey: key(org, app) }),
  });
}

export function useAck(org: string, app: string) {
  const project = useProject(org, app);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, until, unack }: { id: string; until?: string; unack?: boolean }) => {
      const p = `${base(org, project, app)}/vulns/${encodeURIComponent(id)}/ack`;
      return unack ? api.del(p) : api.post(p, until ? { until } : {});
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: key(org, app) }),
  });
}

export function useSavePolicy(org: string, app: string) {
  const project = useProject(org, app);
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: VulnPolicy) => api.put<VulnPolicy>(`${base(org, project, app)}/vuln-policy`, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: key(org, app) }),
  });
}

// worst returns the highest severity among a dependency's findings, optionally only unacknowledged ones.
export function worst(dep: Dependency, unackedOnly = false): Severity | null {
  let w: Severity | null = null;
  for (const f of dep.findings) {
    if (unackedOnly && f.acknowledged) continue;
    if (!w || SEVERITY_RANK[f.severity] > SEVERITY_RANK[w]) w = f.severity;
  }
  return w;
}

// isBlocking reports whether the active policy has an unacknowledged finding at or above its level.
export function isBlocking(items: Dependency[], policy: VulnPolicy): boolean {
  if (!policy.lock_enabled) return false;
  const min = SEVERITY_RANK[policy.level];
  return items.some((d) => d.findings.some((f) => !f.acknowledged && SEVERITY_RANK[f.severity] >= min));
}
