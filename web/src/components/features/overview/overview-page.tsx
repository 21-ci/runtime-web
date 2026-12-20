import { Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronDown, History, Rocket } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { appPath, useAppView } from "@/components/features/app-header/hooks";
import { useIsInstanceAdmin } from "@/components/features/admin/gate";
import { PlacementCard } from "@/components/features/admin/cluster/placement-card";
import type { Domain } from "@/components/features/domains/domains-panel";
import { LogsView } from "@/components/features/logs/logs-view";
import { CopyButton } from "@/components/ui/url-bar";
import { api } from "@/lib/api";
import { AppPreview } from "@/components/features/editor/app-preview";
import { useFiles } from "@/components/features/editor/hooks";
import { QueryError } from "@/components/features/empty/query-error";
import { eventNote, groupEvents, groupTitle } from "@/components/features/deployments/event-text";
import { useVersions } from "@/components/features/deployments/use-versions";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { EmptyState } from "@/components/ui/empty-state";
import { StatTile } from "@/components/ui/page-header";
import { SectionCard, SMALL_CONTROL } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { Timeline, type TimelineItem } from "@/components/ui/timeline";
import { formatCount, formatDateTime, formatRelative } from "@/lib/format";
import { cn } from "@/lib/utils";

import { BuildBadge } from "./apps-table";
import { FirstRun } from "./first-run";
import { useAppEvents, useAppStats } from "./hooks";

const ACTIVITY_ITEMS = 5;
const LINK = "text-[13px] text-muted hover:text-text hover:underline";

function PreviewCard({ org, app, url }: { org: string; app: string; url: string }) {
  const { t } = useTranslation("overview");
  // Collapsed on a phone, where the frame would push the figures off the first screen and spend a request unasked.
  const [open, setOpen] = useState(() => !window.matchMedia("(max-width: 767px)").matches);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col gap-2">
      <CollapsibleTrigger className="flex min-h-8 cursor-pointer items-center gap-1.5 self-start rounded-sm text-[15px] font-semibold text-text outline-none focus-visible:ring-2 focus-visible:ring-focus">
        <ChevronDown aria-hidden="true" className={cn("size-4 text-muted transition-transform", !open && "-rotate-90")} />
        {t("preview")}
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2">
        <AppPreview org={org} app={app} url={url} title={t("preview")} className="min-h-[96px]" hideUrlBar />
      </CollapsibleContent>
    </Collapsible>
  );
}

function LastHour({ org, app }: { org: string; app: string }) {
  const { t } = useTranslation(["overview", "common"]);
  const stats = useAppStats(org, app, "1h");
  const versions = useVersions(org, app);
  const links = (
    <span className="flex gap-3">
      <Link to="/$org/apps/$app/analytics" params={{ org, app }} className={LINK}>
        {t("stats.viewAnalytics")}
      </Link>
      <Link to="/$org/apps/$app/logs" params={{ org, app }} className={LINK}>
        {t("stats.viewLogs")}
      </Link>
    </span>
  );
  const na = t("common:na");
  const d = stats.data;
  return (
    <SectionCard title={t("stats.title")} actions={links}>
      {stats.isError ? (
        <QueryError error={stats.error} onRetry={() => void stats.refetch()} notFoundTitle={t("stats.notFound")} />
      ) : stats.isPending ? (
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4" aria-busy="true">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-[72px]" />
          ))}
        </div>
      ) : (
        <>
        {!d?.requests ? <p className="text-sm text-muted">{t("stats.noRequests")}</p> : null}
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4 [&_dd]:text-[28px] [&_dd]:font-bold [&_dd]:leading-9">
          <StatTile label={t("stats.requests")} value={typeof d?.requests === "number" ? formatCount(d.requests) : na} />
          <StatTile label={t("stats.errors")} value={typeof d?.errors === "number" ? formatCount(d.errors) : na} />
          <StatTile label={t("stats.p95")} value={typeof d?.p95_ms === "number" ? `${formatCount(Math.round(d.p95_ms))} ms` : na} />
          <StatTile label={t("overviewConsole.versionsAllTime")} value={versions.data ? formatCount(versions.data.length) : na} />
        </dl>
        </>
      )}
    </SectionCard>
  );
}

function LastDeployment({ org, app }: { org: string; app: string }) {
  const { t } = useTranslation("overview");
  const versions = useVersions(org, app);
  const latest = [...(versions.data ?? [])].sort((a, b) => b.version - a.version).slice(0, 3);
  const last = latest[0];
  return (
    <SectionCard
      className="h-full"
      title={t("lastDeployment.title")}
      actions={
        <Link to="/$org/apps/$app/deployments" params={{ org, app }} className={SMALL_CONTROL}>
          {t("lastDeployment.all")}
        </Link>
      }
    >
      {versions.isError ? (
        <QueryError error={versions.error} onRetry={() => void versions.refetch()} notFoundTitle={t("lastDeployment.title")} />
      ) : versions.isPending ? (
        <Skeleton className="h-24 w-full" />
      ) : !last ? (
        <EmptyState bare entity="versions" icon={History} title={t("lastDeployment.emptyTitle")} description={t("lastDeployment.emptyDescription")} />
      ) : (
        <ul className="divide-y divide-line">
          {latest.map((version) => (
            <li key={version.version} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
              <div className="flex min-w-0 flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm">{`v${version.version}`}</span>
                  <BuildBadge state={version.build_state} />
                  {version.live ? <Badge variant="blue">{t("lastDeployment.live")}</Badge> : null}
                </div>
                <span className="text-[13px] text-muted">{version.author ? version.author.name : t("lastDeployment.outside")}</span>
              </div>
              <span className="text-xs text-muted" title={formatDateTime(version.created_at)}>{formatRelative(version.created_at)}</span>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

function Activity({ org, app }: { org: string; app: string }) {
  const { t } = useTranslation(["overview", "common"]);
  const events = useAppEvents(org, app);
  const groups = groupEvents(events.data?.pages.flatMap((p) => p.items) ?? []).slice(0, ACTIVITY_ITEMS);
  const items: TimelineItem[] = groups.map((g) => {
    const failed = g.change ? g.change.failed : /fail/.test(g.events[0]?.kind ?? "");
    const first = g.events[0];
    const note = g.change || !first ? null : eventNote(first);
    return {
      id: g.key,
      icon: failed ? AlertTriangle : g.change ? Rocket : History,
      hue: failed ? "red" : g.change ? "blue" : "gray",
      title: groupTitle(g),
      at: g.ts,
      ...(note ? { actor: note } : {}),
    };
  });
  return (
    <SectionCard
      className="h-full"
      title={t("activity.title")}
      actions={
        <Link to="/$org/apps/$app/deployments" params={{ org, app }} className={SMALL_CONTROL}>
          {t("common:viewAll")}
        </Link>
      }
    >
      {events.isError ? (
        <QueryError error={events.error} onRetry={() => void events.refetch()} notFoundTitle={t("events.notFound")} />
      ) : events.isPending ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-6" />
          <Skeleton className="h-6" />
          <Skeleton className="h-6" />
        </div>
      ) : items.length === 0 ? (
        <EmptyState bare entity="audit" icon={History} title={t("events.emptyTitle")} description={t("events.emptyDescription")} />
      ) : (
        <Timeline items={items} />
      )}
    </SectionCard>
  );
}

function DomainsSummary({ org, app, url }: { org: string; app: string; url: string }) {
  const { t } = useTranslation(["overview", "domains"]);
  const domains = useQuery({
    queryKey: ["domains", org, app],
    queryFn: () => api.get<{ items: Domain[] }>(`${appPath(org, app)}/domains`).then((r) => r.items),
  });
  return (
    <SectionCard title={t("overviewConsole.domains")} actions={<Link to="/$org/apps/$app/domains" params={{ org, app }} className={SMALL_CONTROL}>{t("overviewConsole.manage")}</Link>}>
      <div className="flex min-w-0 items-center gap-1">
        <a href={url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate font-mono text-[13px] text-accent hover:underline">{url}</a>
        <CopyButton text={url} />
      </div>
      {domains.isError ? <QueryError error={domains.error} onRetry={() => void domains.refetch()} notFoundTitle={t("overviewConsole.domains")} /> : domains.isPending ? <Skeleton className="h-5" /> : (
        <ul className="flex flex-col gap-3">
          {domains.data.map((domain) => <li key={domain.id} className="flex flex-wrap items-center justify-between gap-2">          <span className="min-w-0 truncate font-mono text-[13px]">{domain.host}</span><Badge variant={domain.status === "active" ? "success" : "outline"}>{t(`domains:status.${domain.status}`)}</Badge></li>)}
        </ul>
      )}
    </SectionCard>
  );
}

export function OverviewPage({ org, app }: { org: string; app: string }) {
  const { t } = useTranslation("overview");
  const view = useAppView(org, app);
  const files = useFiles(org, app);
  const instanceAdmin = useIsInstanceAdmin();

  if (view.isError) {
    return <QueryError error={view.error} onRetry={() => void view.refetch()} notFoundTitle={t("app.notFound")} />;
  }
  if (view.isPending) {
    return (
      <div className="flex flex-col gap-4" aria-busy="true">
        <Skeleton className="h-[200px] w-full" />
        <Skeleton className="h-28 w-full" />
        <div className="grid gap-4 lg:grid-cols-2">
          <Skeleton className="h-48" />
          <Skeleton className="h-48" />
        </div>
      </div>
    );
  }

  const a = view.data;
  const sourceVersion = files.data?.version;
  const sourceTitle =
    sourceVersion === undefined || sourceVersion === a.live_version
      ? t("overviewConsole.source")
      : sourceVersion === 0
        ? t("overviewConsole.sourceStarter")
        : t("overviewConsole.sourceSaved", { version: sourceVersion });
  return (
    <div className="flex flex-col gap-6">
      {a.status.last_error ? (
        <p role="note" className="rounded-lg border border-danger/30 bg-danger-soft px-4 py-3 text-sm text-danger-text">
          {t("lastError", { error: a.status.last_error })}
        </p>
      ) : null}
      <LastHour org={org} app={app} />
      <div className="grid min-w-0 items-start gap-6 lg:grid-cols-3">
        <div className="flex min-w-0 flex-col gap-6 lg:col-span-2">
          <LastDeployment org={org} app={app} />
          <SectionCard className="order-first lg:order-none" title={t("overviewConsole.logs")} actions={<Link to="/$org/apps/$app/logs" params={{ org, app }} className={SMALL_CONTROL}>{t("stats.viewLogs")}</Link>}>
            <div className="min-w-0 overflow-hidden rounded-md border border-line bg-panel"><LogsView org={org} app={app} compact glance={5} /></div>
          </SectionCard>
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <DomainsSummary org={org} app={app} url={a.url} />
          <SectionCard title={sourceTitle} actions={<Link to="/$org/apps/$app/code" params={{ org, app }} className={SMALL_CONTROL}>{t("overviewConsole.edit")}</Link>}>
            {files.isError ? <QueryError error={files.error} onRetry={() => void files.refetch()} notFoundTitle={t("overviewConsole.source")} /> : files.isPending ? <Skeleton className="h-16" /> : (
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 text-[13px]">
                <dt className="text-muted">{t("overviewConsole.entry")}</dt><dd className="break-all font-mono">{files.data.entry}</dd>
                <dt className="text-muted">{t("overviewConsole.files")}</dt><dd>{formatCount(Object.keys(files.data.files).length)}</dd>
                <dt className="text-muted">{t("overviewConsole.runtime")}</dt><dd className="break-all font-mono">{a.runtime}</dd>
              </dl>
            )}
          </SectionCard>
        </div>
      </div>
      <PreviewCard org={org} app={app} url={a.url} />
      {a.live_version !== null && a.live_version <= 1 ? (
        <FirstRun org={org} app={app} url={a.url} access={a.access} source={files.data ? files.data.files[files.data.entry] : undefined} />
      ) : null}
      <Activity org={org} app={app} />
      {instanceAdmin && a.id ? <PlacementCard service={a.id} /> : null}
    </div>
  );
}
