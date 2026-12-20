import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";

export type EngineName = "deno" | "wasm";

// EngineView is one engine as the node reports it (GET /api/admin/node/engines). `cpu_cores` null means
// no limit; 0 means the engine takes no new work. `available` false: not built into this node.
export type EngineView = {
  engine: EngineName;
  available: boolean;
  enabled: boolean;
  cpu_cores: number | null;
  state: "active" | "draining" | "disabled";
  inflight: number;
  updated_at: number | null;
};
export type EnginesView = { host_cores: number; engines: EngineView[] };
// Omitted keys stay as they are; `cpu_cores: null` clears the limit.
export type EngineUpdate = { cpu_cores?: number | null; enabled?: boolean };

const KEY = ["admin", "engines"] as const;
// The card shows its own write errors, so the global toast is skipped.
const inline = { skipGlobalError: true } as const;

export function useEngines() {
  return useQuery({ queryKey: KEY, queryFn: () => api.get<EnginesView>("/admin/node/engines"), refetchInterval: 10_000 });
}

export function useUpdateEngine(engine: EngineName) {
  const qc = useQueryClient();
  return useMutation({
    meta: inline,
    retry: false,
    mutationFn: (body: EngineUpdate) => api.put<EngineView>(`/admin/node/engines/${engine}`, body),
    onSuccess: (view) =>
      qc.setQueryData<EnginesView>(KEY, (old) =>
        old ? { ...old, engines: old.engines.map((e) => (e.engine === view.engine ? view : e)) } : old,
      ),
    // A failed write may still have raced a change elsewhere: re-read the truth.
    onError: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
}
