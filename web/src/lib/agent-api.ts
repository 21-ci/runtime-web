import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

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
  /** The run this turn opened: the durable timeline of what the turn did. */
  run_id: string;
  messages: AgentMessage[];
  pending: PendingAction[];
};

export type ActionResponse = {
  status: "done" | "rejected" | "failed";
  result?: unknown;
  error?: string;
};

export type ActionDecision = "approve" | "reject";

// ---- runs and events ----

export type RunStatus = "running" | "waiting" | "finished";
export type RunOutcome = "answered" | "applied" | "partial" | "rejected" | "failed" | "denied" | "interrupted";
export type RunEventKind = "intent" | "message" | "tool" | "proposed" | "decision" | "execution" | "build" | "activation" | "health" | "error";
export type RunEventStatus = "ok" | "pending" | "failed" | "rejected" | "denied" | "interrupted" | "unknown" | "errors";
export type RunActorType = "human" | "agent" | "system";

/** What the console still follows of the version an action created. Null when the action made none. */
export type AgentRunDeploy = {
  app: string;
  version: number | null;
  build: "building" | "ready" | "failed" | null;
  live: boolean;
  health: { requests: number; errors: number } | null;
  done: boolean;
};

export type AgentRun = {
  id: string;
  conversation_id: string;
  user: { id: string; name: string };
  /** The intent text. Empty on another admin's run. */
  message: string;
  /** The first tool call or proposal, safe for every admin. */
  subject: string;
  model: string;
  status: RunStatus;
  outcome: RunOutcome | null;
  /** A stable code when the turn stopped early. */
  error: string | null;
  counts: { pending: number; applied: number; failed: number; rejected: number };
  deploy: AgentRunDeploy | null;
  last_event_seq: number;
  created_at: number;
  updated_at: number;
  finished_at: number | null;
};

export type AgentEvent = {
  /** `<run id>:<seq>`, stable. */
  id: string;
  run_id: string;
  /** Orders the events of one run. */
  seq: number;
  ts: number;
  actor: { type: RunActorType; id: string; name?: string };
  kind: RunEventKind;
  status: RunEventStatus;
  tool: string | null;
  action_id: string | null;
  resource: { type: string; id: string } | null;
  version: number | null;
  /** Empty on the intent and the agent's prose of another admin's run. */
  summary: string;
  data: unknown;
};

export type AgentChange = {
  path: string;
  before: unknown;
  after: unknown;
  /** `after` is a value about to be stored as a secret. Another admin reads "***". */
  secret?: boolean;
};

export type AgentDigest = { key: string; digest: string };

export type AgentDiff = {
  action_id: string;
  tool: string;
  status: string;
  summary: string;
  changes: AgentChange[];
  /** The state at proposal, and the same state now. Null when the tool has none. */
  base: AgentDigest | null;
  current: AgentDigest | null;
  /** The target moved since the proposal: approving will not run the action. */
  stale: boolean;
};

/** `active` is a run that still needs time or a decision. */
export type RunFilter = "all" | "active" | "finished";

type RunPage = { items: AgentRun[]; next_cursor: string | null };
type EventPage = { items: AgentEvent[]; next_after: number | null };

const agentPath = (org: string) => `/orgs/${encodeURIComponent(org)}/agent`;

/** An open run is re-read this often, so a deployment fills in without a reload. */
const POLL_MS = 2000;

const EVENTS_PAGE = 50;

/** True while a run can still change: the turn is open, a decision is owed, or a deployment is being followed. */
export const runIsOpen = (run: AgentRun | undefined): boolean =>
  run !== undefined && (run.status !== "finished" || (run.deploy !== null && !run.deploy.done));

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
  const qc = useQueryClient();
  return useMutation({
    meta: { skipGlobalError: true },
    mutationFn: (body: AgentChatRequest) => api.post<AgentChatResponse>(`${agentPath(org)}/chat`, body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["agent-runs", org] }),
  });
}

export function useDecideAction(org: string) {
  const qc = useQueryClient();
  return useMutation({
    meta: { skipGlobalError: true },
    mutationFn: ({ id, decision }: { id: string; decision: ActionDecision }) =>
      api.post<ActionResponse>(
        `${agentPath(org)}/actions/${encodeURIComponent(id)}/${decision === "approve" ? "approve" : "reject"}`,
      ),
    onSuccess: (_res, { id }) => {
      // The run behind the action now shows the decision and what it did.
      for (const key of ["agent-run", "agent-runs", "agent-run-events"]) void qc.invalidateQueries({ queryKey: [key, org] });
      void qc.invalidateQueries({ queryKey: ["agent-diff", org, id] });
    },
  });
}

/** The org's runs, newest first, a page at a time. */
export function useAgentRuns(org: string, filter: RunFilter, poll = false) {
  return useInfiniteQuery({
    queryKey: ["agent-runs", org, filter],
    queryFn: ({ pageParam }) => {
      const q = new URLSearchParams({ limit: "20" });
      if (filter !== "all") q.set("status", filter);
      if (pageParam) q.set("cursor", pageParam);
      return api.get<RunPage>(`${agentPath(org)}/runs?${q.toString()}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    refetchInterval: poll ? POLL_MS : false,
  });
}

export function useAgentRun(org: string, id: string | null) {
  return useQuery({
    queryKey: ["agent-run", org, id],
    queryFn: () => api.get<AgentRun>(`${agentPath(org)}/runs/${encodeURIComponent(id ?? "")}`),
    enabled: Boolean(id),
    refetchInterval: (query) => (runIsOpen(query.state.data) ? POLL_MS : false),
  });
}

/**
 * One run's events in server order. Polling re-reads every page from its own start, and the server
 * sends only what follows that start, so an event that arrives late keeps its place and none is shown twice.
 */
export function useAgentRunEvents(org: string, id: string | null, poll = false) {
  const query = useInfiniteQuery({
    queryKey: ["agent-run-events", org, id],
    queryFn: ({ pageParam }) =>
      api.get<EventPage>(`${agentPath(org)}/runs/${encodeURIComponent(id ?? "")}/events?after=${pageParam}&limit=${EVENTS_PAGE}`),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next_after ?? undefined,
    refetchInterval: poll ? POLL_MS : false,
    enabled: Boolean(id),
  });
  const bySeq = new Map<number, AgentEvent>();
  for (const page of query.data?.pages ?? []) for (const e of page.items) bySeq.set(e.seq, e);
  return { ...query, events: [...bySeq.values()].sort((a, b) => a.seq - b.seq) };
}

export function useActionDiff(org: string, actionId: string | null) {
  return useQuery({
    queryKey: ["agent-diff", org, actionId],
    queryFn: () => api.get<AgentDiff>(`${agentPath(org)}/actions/${encodeURIComponent(actionId ?? "")}/diff`),
    enabled: Boolean(actionId),
    meta: { skipGlobalError: true },
  });
}

/** The server file of one run's events; the browser fetches it under the session cookie. */
export const runEventsExportPath = (org: string, id: string, format: "csv" | "ndjson"): string =>
  `/api${agentPath(org)}/runs/${encodeURIComponent(id)}/events?format=${format}`;
