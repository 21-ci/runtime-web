import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";

const enc = encodeURIComponent;

export type Severity = "critical" | "high" | "medium" | "low";
export type GraphService = { id: string; slug: string; name: string | null; project: string; environment: string; status: string; live_version: number | null };
export type Graph = {
  projects: { slug: string; services: number }[];
  services: GraphService[];
  service_edges: { from: string; to: string; via: "slug" | "id" | "env" }[];
  project_edges: { from: string; to: string; count: number }[];
  truncated: boolean;
};
export type MetricsWindow = "5m" | "1h" | "24h";
export type ServiceMetrics = {
  slug: string; name: string | null; project: string; environment: string; build_state: string; inflight: number;
  requests: number; errors: number; error_rate: number; rps: number; p50_ms: number; p95_ms: number; p99_ms: number;
  running: number | null; queued: number | null; limit: number | null; sockets: number | null;
  series: { ts: number; count: number; errors: number; p95_ms: number }[]; failed: boolean;
};
export type MetricsView = { window: string; at: number; step_s: number; services: ServiceMetrics[]; truncated: boolean };
export type SecurityRow = {
  slug: string; name: string | null; project: string; environment: string; live_version: number | null; scanned_at: number | null;
  dependencies: number; counts: Record<Severity, number>; acknowledged: number; lock_enabled: boolean;
  blocked: { reason: string; level: string; since: number } | null;
};
export type SecurityView = { scan_enabled: boolean; services: SecurityRow[]; totals: Record<Severity, number>; truncated: boolean };

export function useGraph(org: string) {
  return useQuery({ queryKey: ["graph", org], queryFn: () => api.get<Graph>(`/orgs/${enc(org)}/graph`) });
}

export function useMetrics(org: string, window: MetricsWindow) {
  return useQuery({
    queryKey: ["metrics", org, window],
    queryFn: () => api.get<MetricsView>(`/orgs/${enc(org)}/metrics?window=${window}`),
    refetchInterval: 15_000,
  });
}

export function useSecurity(org: string) {
  return useQuery({ queryKey: ["security", org], queryFn: () => api.get<SecurityView>(`/orgs/${enc(org)}/security`) });
}

export function useRescan(org: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (apps: string[]) => api.post<{ failed: string[] }>(`/orgs/${enc(org)}/security/rescan`, { apps }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["security", org] }),
  });
}
