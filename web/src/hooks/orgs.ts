import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { api } from "@/lib/api";
import type { OrgRole } from "@/lib/types";

// Shapes from docs/reference/api.md §2 and §8.1. Timestamps are unix milliseconds.
export type Org = { id: string; slug: string; name: string; created_at: number; role: OrgRole | null };
export type Project = {
  slug: string;
  name: string;
  environments: string[];
  created_at: number;
  updated_at: number;
  role: "admin" | "developer" | "viewer";
  egress?: { tcp_ports: number[] } | null;
  effective_tcp_ports?: number[] | null;
};
export type AppSummary = {
  slug: string;
  name: string | null;
  project: string;
  environment: string;
  live_version: number | null;
  status: { build_state: string; tier: string; last_error: string | null };
};
export type Quota = { limit: number | null; used: number; remaining: number | null; period: string };
export type Limits = {
  day: string;
  resets_at: number;
  invocations: Quota;
  egress_bytes: Quota;
  storage_bytes: Quota;
  services: Quota;
  schedules: Quota;
  /** Trigger kinds the org's runtime plan allows (`plan.allowed_triggers`); null when unknown. */
  allowed_triggers: string[] | null;
  /** Branches and previews counted in services, which the App lists hide; null when the node does not say. */
  hidden_services?: number | null;
};
export type Usage = {
  app: string | null;
  day: string;
  invocations: number;
  cpu_ms: number;
  egress_bytes: number;
  storage_bytes: number;
};
export type Template =
  | "http" | "cron" | "queue" | "sqlite-crud" | "website" | "shortener" | "rest-api" | "kv-counter" | "telegram-webhook"
  | "wasm-js-hello" | "wasm-js-json-api" | "wasm-rust-hello" | "wasm-python-hello" | "wasm-rust-src-hello" | "wasm-c-hello" | "wasm-cpp-hello" | "wasm-go-hello";

/** What the console can do for new apps; `wasm_languages` lists what it can compile to WASM (empty on its runtime: no compiler). */
export function useAppCapabilities(org: string) {
  return useQuery({
    queryKey: ["app-capabilities", org],
    queryFn: () => api.get<{ wasm_build: boolean; wasm_languages: string[] }>(`/orgs/${enc(org)}/app-capabilities`),
    staleTime: 5 * 60_000,
  });
}

export interface AppIconChoice {
  icon: string;
  hue: string;
}

/** The icon the org's apps were given, by app slug. */
export function useAppIcons(org: string) {
  return useQuery({
    queryKey: ["app-icons", org],
    queryFn: () => api.get<{ items: Record<string, AppIconChoice> }>(`/orgs/${enc(org)}/app-icons`).then((r) => r.items),
  });
}

export function useSetAppIcon(org: string, app: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (choice: AppIconChoice) => api.put<void>(`/orgs/${enc(org)}/apps/${enc(app)}/icon`, choice),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["app-icons", org] }),
  });
}

export function useOrgs() {
  return useQuery({
    queryKey: ["orgs"],
    queryFn: () => api.get<{ items: Org[] }>("/orgs").then((r) => r.items),
  });
}

export function useProjects(org: string) {
  return useQuery({
    queryKey: ["projects", org],
    queryFn: () => api.get<{ items: Project[] }>(`/orgs/${enc(org)}/projects`).then((r) => r.items),
  });
}

export function useEnvironments(org: string, project: string) {
  return useQuery({
    queryKey: ["environments", org, project],
    queryFn: () =>
      api.get<{ items: string[] }>(`/orgs/${enc(org)}/projects/${enc(project)}/environments`).then((r) => r.items),
    enabled: project !== "",
  });
}

// useApps lists apps for the org, optionally filtered to one project (first page only in v1 UI).
export function useApps(org: string, project?: string) {
  return useQuery({
    queryKey: ["apps", org, project ?? "*"],
    queryFn: () => {
      const q = project ? `?project=${enc(project)}&limit=200` : "?limit=200";
      return api.get<{ items: AppSummary[] }>(`/orgs/${enc(org)}/apps${q}`).then((r) => r.items);
    },
  });
}

export function useLimits(org: string) {
  return useQuery({
    queryKey: ["limits", org],
    queryFn: () => api.get<Limits>(`/orgs/${enc(org)}/limits`),
  });
}

// useUsage is only called for owners and admins (the card is hidden for members).
// useUsage reads one runtime day (UTC, "YYYY-MM-DD"): the runtime resets its counters at UTC midnight.
export function useUsage(org: string, enabled: boolean, day: string) {
  return useQuery({
    queryKey: ["usage", org, day],
    queryFn: () => api.get<{ items: Usage[] }>(`/orgs/${enc(org)}/usage?from=${day}&to=${day}`).then((r) => r.items),
    enabled,
  });
}

export function useCreateProject(org: string) {
  const qc = useQueryClient();
  return useMutation({
    // The form decides what to toast (field errors inline, others via handleMutationError).
    meta: { skipGlobalError: true },
    mutationFn: (body: { slug: string; name?: string; environments: string[] }) =>
      api.post<Project>(`/orgs/${enc(org)}/projects`, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["projects", org] }),
  });
}

export function useUpdateProjectNetwork(org: string, project: string) {
  const qc = useQueryClient();
  return useMutation({
    meta: { skipGlobalError: true },
    mutationFn: (egress: { tcp_ports: number[] } | null) =>
      api.patch<Project>(`/orgs/${enc(org)}/projects/${enc(project)}`, { egress }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["projects", org] }),
  });
}
// useAddEnvironment adds one environment to a project (idempotent).
export function useAddEnvironment(org: string) {
  const qc = useQueryClient();
  return useMutation({
    meta: { skipGlobalError: true },
    mutationFn: ({ project, name }: { project: string; name: string }) =>
      api.post<{ items: string[] }>(`/orgs/${enc(org)}/projects/${enc(project)}/environments`, { name }),
    onSuccess: (_r, v) => qc.invalidateQueries({ queryKey: ["environments", org, v.project] }),
  });
}

export type CreateAppInput = {
  project: string;
  environment: string;
  slug: string;
  template: Template;
  name?: string;
};

export function useCreateApp(org: string) {
  const qc = useQueryClient();
  return useMutation({
    meta: { skipGlobalError: true },
    mutationFn: (body: CreateAppInput) => api.post<AppSummary>(`/orgs/${enc(org)}/apps`, body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["apps", org] }),
  });
}

function enc(s: string) {
  return encodeURIComponent(s);
}
