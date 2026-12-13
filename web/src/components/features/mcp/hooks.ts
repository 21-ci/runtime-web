import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";

export type McpAuth = "none" | "bearer" | "oauth";
export type McpStatus = "ready" | "needs_auth" | "error";
export type McpConnection = {
  id: string; name: string; url: string; auth: McpAuth; status: McpStatus; scope: string | null; issuer: string | null;
  client_id: string | null; expires_at: number | null; last_error: string | null; created_at: number;
};
export type McpNew = { name: string; url: string; auth: McpAuth; bearer_token?: string; client_id?: string; client_secret?: string; scope?: string };
export type McpTest = { ok: boolean; error?: string; server?: { name: string | null; version: string | null }; protocol?: string | null; tools?: { name: string; description: string | null }[] };

const base = (org: string) => `/orgs/${encodeURIComponent(org)}/mcp/connections`;

export function useMcpConnections(org: string, enabled: boolean) {
  return useQuery({ queryKey: ["mcp", org], enabled, queryFn: () => api.get<{ items: McpConnection[] }>(base(org)).then((r) => r.items) });
}

export function useMcpActions(org: string) {
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["mcp", org] });
  return {
    create: useMutation({ meta: { skipGlobalError: true }, mutationFn: (b: McpNew) => api.post<McpConnection>(base(org), b), onSuccess: refresh }),
    remove: useMutation({ mutationFn: (id: string) => api.del<void>(`${base(org)}/${encodeURIComponent(id)}`), onSuccess: refresh }),
    disconnect: useMutation({ mutationFn: (id: string) => api.post<McpConnection>(`${base(org)}/${encodeURIComponent(id)}/disconnect`), onSuccess: refresh }),
    test: useMutation({ meta: { skipGlobalError: true }, mutationFn: (id: string) => api.post<McpTest>(`${base(org)}/${encodeURIComponent(id)}/test`), onSettled: refresh }),
    authorize: useMutation({ meta: { skipGlobalError: true }, mutationFn: (id: string) => api.post<{ location: string }>(`${base(org)}/${encodeURIComponent(id)}/authorize`) }),
  };
}
