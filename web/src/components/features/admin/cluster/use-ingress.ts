import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "@/lib/api";

export type IngressView = {
  generation: number;
  targets: { name: string; applied_generation: number; phase: string; error: string | null }[];
  instances: { node_id: string; address: string; enabled: boolean }[];
  history: { at_ms: number; reason: string }[];
};
const key = ["admin", "cluster", "ingress"] as const;
const path = "/admin/cluster/ingress";
export function useIngress() {
  return useQuery({ queryKey: key, queryFn: () => api.get<IngressView>(path), refetchInterval: 10_000 });
}
export function useEnableIngress() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: { node_id: string; enabled: boolean; generation: number }) => api.put<IngressView>(path, body),
    onSuccess: (view) => client.setQueryData(key, view),
    onError: async (error) => {
      if (error instanceof ApiError && error.status === 409) await client.invalidateQueries({ queryKey: key });
    },
    retry: false,
  });
}
