import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { api } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";

// Wire shapes follow runtime/crates/rt-types/src/cluster.rs.
export type NodeRole = "voter" | "replica" | "witness";
export type ClusterSettings = {
  expose_heartbeat: boolean;
  heartbeat_ms: number;
  election_timeout_ms: number;
  auto_failover: boolean;
  auto_failback: boolean;
};
export type ClusterView = {
  mode: "single" | "cluster";
  cluster_id: string | null;
  name: string | null;
  node_id: string;
  leader_id: string | null;
  term: number;
  epoch: number;
  has_quorum: boolean;
  voters: number;
  warning: string | null;
  protocol_version: number;
  settings: ClusterSettings;
};
export type NodeView = {
  id: string;
  name: string;
  advertise_addr: string;
  region: string | null;
  zone: string | null;
  role: NodeRole;
  state: string;
  priority: number;
  weight: number;
  is_leader: boolean;
  version: string;
  protocol_version: number;
  rtt_ms: number | null;
  repl_lag_secs: number | null;
  cpu_pct: number | null;
  mem_pct: number | null;
};
export type ClusterEvent = { at_ms: number; kind: string; node_id: string | null; detail: unknown };
export type NodePatch = { priority?: number; weight?: number; drain?: boolean };
export type SettingsPatch = Partial<ClusterSettings>;

const BASE = "/admin/cluster";
const POLL_MS = 10_000;
export const CLUSTER_KEY = ["admin", "cluster"] as const;

export function useClusterView() {
  return useQuery({ queryKey: CLUSTER_KEY, queryFn: () => api.get<ClusterView>(BASE), refetchInterval: POLL_MS });
}

export function useClusterNodes(enabled: boolean) {
  return useQuery({ queryKey: [...CLUSTER_KEY, "nodes"], queryFn: () => api.get<NodeView[]>(`${BASE}/nodes`), enabled, refetchInterval: POLL_MS });
}

export function useClusterEvents(enabled: boolean) {
  return useQuery({ queryKey: [...CLUSTER_KEY, "events"], queryFn: () => api.get<ClusterEvent[]>(`${BASE}/events?limit=50`), enabled });
}

// useClusterAction runs one mutation, refreshes every cluster query afterwards and toasts failures.
export function useClusterAction<V, R = unknown>(fn: (v: V) => Promise<R>, opts: { success?: string; onSuccess?: (r: R) => void } = {}) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: CLUSTER_KEY });
      if (opts.success) toast.success(opts.success);
      opts.onSuccess?.(r);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
}

export const clusterApi = {
  create: (b: Record<string, unknown>) => api.post<ClusterView>(BASE, b),
  join: (b: Record<string, unknown>) => api.post<ClusterView>(`${BASE}/join`, b),
  leave: () => api.post<void>(`${BASE}/leave`),
  patchNode: (id: string, b: NodePatch) => api.put<NodeView>(`${BASE}/nodes/${encodeURIComponent(id)}`, b),
  removeNode: (id: string) => api.del<void>(`${BASE}/nodes/${encodeURIComponent(id)}`),
  token: (b: { role: NodeRole; ttl_secs: number }) => api.post<{ token: string; expires_at: number }>(`${BASE}/join-tokens`, b),
  settings: (b: SettingsPatch) => api.put<ClusterSettings>(`${BASE}/settings`, b),
  transfer: (node_id: string) => api.post<ClusterView>(`${BASE}/leader/transfer`, { node_id }),
  promote: (node_id: string, confirm: string) => api.post<ClusterView>(`${BASE}/promote`, { node_id, confirm }),
};
