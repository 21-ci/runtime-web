// RunBrowser is the agent's supervision view: the org's runs on the left, the selected run on the right.
// It is a standalone component; the shell package mounts it on a route.

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "@tanstack/react-router";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ExportMenu } from "@/components/ui/export-menu";
import { PageHeader } from "@/components/ui/page-header";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Bot, History } from "lucide-react";

import { formatRelative } from "@/lib/format";
import {
  runEventsExportPath,
  runIsOpen,
  useAgentRun,
  useAgentRunEvents,
  useAgentRuns,
  type AgentRun,
  type RunFilter,
} from "@/lib/agent-api";

import { ApprovalCard } from "./approval-card";
import { nextActionOf, pendingProposals, runBadge } from "./run-labels";
import { PhaseBar, RunTimeline } from "./run-timeline";

const NO_RUN: AgentRun[] = [];

function RunRow({ run, selected, onSelect }: { run: AgentRun; selected: boolean; onSelect: () => void }) {
  const { t } = useTranslation("agent");
  const badge = runBadge(run);
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className="flex w-full cursor-pointer flex-col gap-1 rounded-md border px-3 py-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-focus"
    >
      <span className="flex w-full items-center justify-between gap-2">
        <span className="min-w-0 truncate text-sm text-text">{run.subject || run.message || t("runs.readOnly")}</span>
        <Badge variant={badge.variant} dot className="shrink-0">
          {t(`runs.status.${badge.key}`)}
        </Badge>
      </span>
      <span className="flex w-full items-center justify-between gap-2 text-[12px] text-muted">
        <span className="truncate">{run.user.name}</span>
        <time dateTime={new Date(run.created_at).toISOString()} className="shrink-0 tabular-nums">
          {formatRelative(run.created_at)}
        </time>
      </span>
    </button>
  );
}

/** RunList is the org's runs, newest first, twenty at a time. */
export function RunList({ org, filter, selected, onSelect, poll = false }: { org: string; filter: RunFilter; selected: string | null; onSelect: (id: string) => void; poll?: boolean }) {
  const { t } = useTranslation(["agent", "common"]);
  const runs = useAgentRuns(org, filter, poll);
  const items = runs.data?.pages.flatMap((p) => p.items) ?? NO_RUN;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      {runs.isPending ? (
        Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-14 w-full" />)
      ) : runs.isError ? (
        <EmptyState variant="error" title={t("runs.loadError")} code="load_failed" details={runs.error instanceof Error ? runs.error.message : undefined} onRetry={() => void runs.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState bare icon={History} entity="overview" title={t("runs.empty.title")} description={t("runs.empty.description")} />
      ) : (
        items.map((run) => (
          <RunRow
            key={run.id}
            run={run}
            selected={run.id === selected}
            onSelect={() => onSelect(run.id)}
          />
        ))
      )}
      {runs.hasNextPage ? (
        <Button variant="ghost" size="sm" disabled={runs.isFetchingNextPage} onClick={() => void runs.fetchNextPage()}>
          {t("loadMore", { ns: "common" })}
        </Button>
      ) : null}
    </div>
  );
}

/** RunDetail follows one run until it ends and shows what still needs the viewer. */
export function RunDetail({ org, runId, canDecide }: { org: string; runId: string | null; canDecide: boolean }) {
  const { t } = useTranslation(["agent", "common"]);
  const [mode, setMode] = useState<"watch" | "details">("watch");
  const run = useAgentRun(org, runId);
  const open = runIsOpen(run.data);
  const timeline = useAgentRunEvents(org, runId, open);
  // A decision made here is left out until the events that record it arrive, so the card does not linger.
  const [settled, setSettled] = useState<readonly string[]>([]);
  const { events, hasNextPage, isFetchingNextPage, fetchNextPage } = timeline;
  // A poll that fills the last page opens the next one, so a long run keeps growing on its own.
  useEffect(() => {
    if (open && hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [open, hasNextPage, isFetchingNextPage, fetchNextPage, timeline.data]);
  const data = run.data;

  if (!runId) {
    return <div className="p-6 text-sm text-muted">{t("runs.pick")}</div>;
  }
  if (run.isPending) return <Skeleton className="h-40 w-full" />;
  if (run.isError) {
    return (
      <EmptyState
        variant="error"
        title={t("runs.runError")}
        code="load_failed"
        details={run.error instanceof Error ? run.error.message : undefined}
        onRetry={() => void run.refetch()}
      />
    );
  }
  if (!data) return null;
  const badge = runBadge(data);
  const next = nextActionOf(data);
  const owedAll = pendingProposals(events);
  const owed = canDecide ? owedAll.filter((e) => !settled.includes(e.action_id ?? "")) : [];
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60">
          <h2 className="break-words text-[15px] font-semibold text-text">{data.subject || t("runs.readOnly")}</h2>
          <p className="text-[13px] text-muted">
            {data.user.name} · <time dateTime={new Date(data.created_at).toISOString()}>{formatRelative(data.created_at)}</time>
            {data.error ? ` · ${t("runs.status.stopped")}: ${data.error}` : null}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={badge.variant} dot>
            {t(`runs.status.${badge.key}`)}
          </Badge>
          <Segmented
            label={t("runs.mode.label")}
            value={mode}
            onChange={setMode}
            options={[
              { value: "watch", label: t("runs.mode.watch") },
              { value: "details", label: t("runs.mode.details") },
            ]}
          />
          <ExportMenu formats={["csv", "ndjson"] as const} href={(f) => runEventsExportPath(org, runId, f)} disabled={events.length === 0} />
        </div>
      </div>

      <p className="text-sm text-text" role="status">
        {t(`runs.next.${next}`)}
      </p>
      {owedAll.length > 0 && !canDecide ? <p className="text-[13px] text-muted">{t("runs.watchOnly")}</p> : null}
      <PhaseBar run={data} events={events} />

      {owed.map((e) => (
        <ApprovalCard
          key={e.action_id}
          org={org}
          actionId={e.action_id ?? ""}
          tool={e.tool ?? ""}
          summary={e.summary}
          onResolved={() => {
            setSettled((prev) => [...prev, e.action_id ?? ""]);
            void run.refetch();
          }}
        />
      ))}

      <div className="flex flex-col gap-2">
        {timeline.isPending ? <Skeleton className="h-32 w-full" /> : <RunTimeline events={events} mode={mode} />}
        {timeline.isError ? <p className="text-[13px] text-danger-text">{t("runs.runError")}</p> : null}
        {timeline.hasNextPage ? (
          <Button variant="ghost" size="sm" className="self-start" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
            {t("loadMore", { ns: "common" })}
          </Button>
        ) : null}
      </div>

      {data.deploy ? (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" asChild>
            <Link to="/$org/apps/$app/deployments" params={{ org, app: data.deploy.app }}>
              {t("runs.links.deployments")}
            </Link>
          </Button>
          <Button variant="secondary" size="sm" asChild>
            <Link to="/$org/apps/$app/logs" params={{ org, app: data.deploy.app }}>
              {t("runs.links.logs")}
            </Link>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** The org's runs and, once one is picked, its timeline. `viewerId` decides who can approve. */
export function RunBrowser({ org, viewerId, initialRunId = null }: { org: string; viewerId: string; initialRunId?: string | null }) {
  const { t } = useTranslation(["agent", "common"]);
  const [filter, setFilter] = useState<RunFilter>("all");
  const [selected, setSelected] = useState<string | null>(initialRunId);
  const selectedRun = useAgentRuns(org, "all").data?.pages.flatMap((p) => p.items).find((r) => r.id === selected);
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <PageHeader icon={Bot} entity="apps" title={t("runs.title")} description={t("runs.description")} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
        <section className="flex min-w-0 flex-col gap-3" aria-label={t("runs.filter.label")}>
          <Segmented
            label={t("runs.filter.label")}
            value={filter}
            onChange={setFilter}
            options={[
              { value: "all", label: t("runs.filter.all") },
              { value: "active", label: t("runs.filter.active") },
              { value: "finished", label: t("runs.filter.finished") },
            ]}
          />
          <RunList org={org} filter={filter} selected={selected} onSelect={setSelected} />
        </section>
        <section className="min-w-0">
          <RunDetail org={org} runId={selected} canDecide={selectedRun?.user.id === viewerId} />
        </section>
      </div>
    </div>
  );
}
