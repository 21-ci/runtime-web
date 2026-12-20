import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";

// RuntimeView is GET/PUT/DELETE /api/runtime: the rt node this console drives. `url` is shown to
// instance admins only. `mode` "embedded" means the console runs on its runtime and the connection
// cannot be changed; "standalone" consoles attach to a runtime by URL and operator token.
export type RuntimeView = {
  connected: boolean;
  url?: string;
  version?: string;
  status: "ok" | "unreachable" | "unauthorized" | "unconfigured";
  checkedAt?: string;
  mode: "standalone" | "embedded";
};

const KEY = ["runtime"] as const;
// Form-driven writes show their own errors, so the global toast is skipped for them.
const inline = { skipGlobalError: true } as const;

export function useRuntime() {
  return useQuery({ queryKey: KEY, queryFn: () => api.get<RuntimeView>("/runtime") });
}

export function useConnectRuntime() {
  const qc = useQueryClient();
  return useMutation({
    meta: inline,
    mutationFn: (body: { url: string; token: string }) => api.put<RuntimeView>("/runtime", body),
    onSuccess: (v) => {
      qc.setQueryData(KEY, v);
      // Orgs and apps come from the runtime: whatever was cached belongs to the old one.
      void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "runtime" && q.queryKey[0] !== "me" });
    },
  });
}

export function useDisconnectRuntime() {
  const qc = useQueryClient();
  return useMutation({
    meta: inline,
    mutationFn: () => api.del<RuntimeView>("/runtime"),
    onSuccess: (v) => qc.setQueryData(KEY, v),
  });
}
