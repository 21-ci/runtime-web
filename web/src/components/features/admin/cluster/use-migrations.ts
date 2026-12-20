import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { CLUSTER_KEY } from "./use-cluster";

export type ServicePlacement = { service: string; primary: string; gen: number; pinned?: boolean; standbys: { node: string; state: "warm" | "synced" | "cold"; lag_ms?: number | null; lag_bytes?: number | null }[] };
export type MigrationView = { id: string; service: string; from: string; to: string; state: string; started_at: string | number; updated_at?: string | number; pause_ms?: number | null; error?: string | null; progress?: { phase?: string; bytes_copied: number; bytes_total: number; lag_bytes: number | null; lag_ms: number | null } };
export type DryRun = { checks: { name: string; ok: boolean; detail: string }[] };
export const PHASES = ["Pending", "Preparing", "CopyingData", "CatchingUp", "Warming", "Freezing", "FinalSync", "Flipping", "Committed"];
export const TERMINAL: Record<string, boolean> = { Committed: true, Released: true, Failed: true, Aborted: true };
const PHASE_NAMES: Record<string, string> = { pending: "Pending", preparing: "Preparing", copying_data: "CopyingData", catching_up: "CatchingUp", warming: "Warming", freezing: "Freezing", final_sync: "FinalSync", flipping: "Flipping", committed: "Committed", aborting: "Aborting", aborted: "Aborted", failed: "Failed" };
function normalizeMigration(migration: MigrationView): MigrationView {
  return { ...migration, state: PHASE_NAMES[migration.state] ?? migration.state };
}
export const migrationApi = {
  start: async (id: string, to: string, dry_run = false) => {
    const result = await api.post<MigrationView | DryRun>(`/admin/services/${encodeURIComponent(id)}/cluster/migrations`, { to, dry_run });
    return "checks" in result ? result : normalizeMigration(result);
  },
  action: async (id: string, mid: string, action: "abort" | "rollback") => normalizeMigration(await api.post<MigrationView>(`/admin/services/${encodeURIComponent(id)}/cluster/migrations/${encodeURIComponent(mid)}/${action}`)),
  placement: (id: string, body: { standbys?: string[]; pinned?: boolean }) => api.put<ServicePlacement>(`/admin/services/${encodeURIComponent(id)}/placement`, body),
};
export function usePlacements(enabled = true) {
  return useQuery({ queryKey: [...CLUSTER_KEY, "placements"], queryFn: () => api.get<{ items: ServicePlacement[] }>("/admin/cluster/placements"), enabled, refetchInterval: 5000 });
}
export function useMigrations(id: string) {
  return useQuery({ queryKey: [...CLUSTER_KEY, "migrations", id], queryFn: async () => {
    const result = await api.get<{ items: MigrationView[] }>(`/admin/services/${encodeURIComponent(id)}/cluster/migrations`);
    return { items: result.items.map(normalizeMigration) };
  }, refetchInterval: 5000 });
}
export function useMigration(id: string, mid?: string) {
  return useQuery({ queryKey: [...CLUSTER_KEY, "migration", id, mid], queryFn: async () => normalizeMigration(await api.get<MigrationView>(`/admin/services/${encodeURIComponent(id)}/cluster/migrations/${encodeURIComponent(mid!)}`)), enabled: !!mid, refetchInterval: (q) => q.state.data && TERMINAL[q.state.data.state] ? false : 1000 });
}
