import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";

import { Badge } from "@/components/ui/badge";
import { BoundedItems } from "@/components/ui/bounded";
import { NoData } from "@/components/ui/no-data";

import { formatRelative } from "@/lib/format";
import { useAgentRuns, type AgentRun } from "@/lib/agent-api";
import { runBadge } from "@/components/features/agent/run-labels";

// ActivityFeed lists the org's latest agent runs for the Activity page. `viewAll` is the shell's link to
// the full supervision view; the runs themselves link there too.
export function ActivityFeed({ org, limit = 5, viewAll, runHref }: { org: string; limit?: number; viewAll?: React.ReactNode; runHref?: (id: string) => string }) {
  const { t } = useTranslation("agent");
  const runs = useAgentRuns(org, "all");
  const items = runs.data?.pages[0]?.items ?? [];
  return (
    <BoundedItems
      items={items}
      maxItems={limit}
      getKey={(r: AgentRun) => r.id}
      viewAll={viewAll}
      empty={<NoData inline hint={runs.isError ? undefined : t("activity.empty")} />}
      renderItem={(r: AgentRun) => {
        const badge = runBadge(r);
        const body = (
          <>
            <span className="min-w-0 flex-1 truncate text-sm text-text">{r.subject || r.message || t("runs.readOnly")}</span>
            <Badge variant={badge.variant} dot className="shrink-0">
              {t(`runs.status.${badge.key}`)}
            </Badge>
            <time dateTime={new Date(r.created_at).toISOString()} className="shrink-0 text-[12px] tabular-nums text-muted">
              {formatRelative(r.created_at)}
            </time>
          </>
        );
        return runHref ? (
          <Link to={runHref(r.id)} className="flex min-h-9 items-center gap-3 rounded-md px-2 py-1.5 outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus">
            {body}
          </Link>
        ) : (
          <div className="flex min-h-9 items-center gap-3 px-2 py-1.5">{body}</div>
        );
      }}
    />
  );
}
