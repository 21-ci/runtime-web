import { api } from "./api";

export type NoticeSeverity = "low" | "medium" | "high" | "critical";

export interface Notice {
  id: string;
  kind: "update" | "advisory";
  severity: NoticeSeverity;
  title: string;
  body: string;
  url: string | null;
  created_at: number;
}

export const NOTICES_KEY = ["notices"] as const;

export const listNotices = () => api.get<{ items: Notice[] }>("/notices");
export const dismissNotice = (id: string) => api.post<void>(`/notices/${encodeURIComponent(id)}/dismiss`);
