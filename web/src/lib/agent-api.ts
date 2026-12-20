import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { ApiError, api } from "@/lib/api";

// Contract: docs/reference/api.md agent section. The API key is write-only: it is sent on save and never returned.
export type ApprovalMode = "manual" | "auto";

export type AgentConfig = {
  base_url: string;
  model: string;
  has_key: boolean;
  approval_mode: ApprovalMode;
};

export type AgentConfigRequest = {
  base_url: string;
  model: string;
  approval_mode: ApprovalMode;
  api_key?: string;
};

export type AgentMessage = {
  role: "user" | "assistant" | "tool";
  content: string;
  tool?: string;
};

export type PendingAction = {
  id: string;
  tool: string;
  args: unknown;
  summary: string;
};

export type AgentChatRequest = {
  conversation_id?: string;
  message: string;
};

export type AgentChatResponse = {
  conversation_id: string;
  messages: AgentMessage[];
  pending: PendingAction[];
};

export type ActionResponse = {
  status: "done" | "rejected" | "failed";
  result?: unknown;
  error?: string;
};

export type ActionDecision = "approve" | "reject";

const agentPath = (org: string) => `/orgs/${encodeURIComponent(org)}/agent`;

// apiErrorMessage returns the server's message for an ApiError and the fallback for anything else.
export function apiErrorMessage(err: unknown, fallback: string): string {
  return err instanceof ApiError && err.message ? err.message : fallback;
}

export function useAgentConfig(org: string, enabled: boolean) {
  return useQuery({
    queryKey: ["agent-config", org],
    queryFn: () => api.get<AgentConfig>(`${agentPath(org)}/config`),
    enabled,
  });
}

export function useSaveAgentConfig(org: string) {
  const qc = useQueryClient();
  return useMutation({
    meta: { skipGlobalError: true },
    mutationFn: (body: AgentConfigRequest) => api.put<AgentConfig>(`${agentPath(org)}/config`, body),
    onSuccess: (config) => qc.setQueryData(["agent-config", org], config),
  });
}

export function useAgentChat(org: string) {
  return useMutation({
    meta: { skipGlobalError: true },
    mutationFn: (body: AgentChatRequest) => api.post<AgentChatResponse>(`${agentPath(org)}/chat`, body),
  });
}

export function useDecideAction(org: string) {
  return useMutation({
    meta: { skipGlobalError: true },
    mutationFn: ({ id, decision }: { id: string; decision: ActionDecision }) =>
      api.post<ActionResponse>(
        `${agentPath(org)}/actions/${encodeURIComponent(id)}/${decision === "approve" ? "approve" : "reject"}`,
      ),
  });
}
