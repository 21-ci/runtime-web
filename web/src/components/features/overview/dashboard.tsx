import { Link } from "@tanstack/react-router";
import { useQueries } from "@tanstack/react-query";
import { ArrowUp, ChevronRight, FolderPlus, Globe, History, Plus, ScrollText, Sparkles } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useRecentActivity } from "@/components/features/audit/hooks";
import { CreateProjectDialog } from "@/components/features/org/create-project-dialog";
import { QuotaBar } from "@/components/features/org/quota-bar";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { SectionCard, SMALL_CONTROL } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { Timeline, type TimelineItem } from "@/components/ui/timeline";
import { useMembers } from "@/components/features/members/hooks";
import { useApps, useProjects } from "@/hooks/orgs";
import type { OrgRole } from "@/lib/types";
import { api } from "@/lib/api";
import type { Domain } from "@/components/features/domains/domains-panel";

import { ProjectsGrid } from "./projects-grid";
import { AgentPanel } from "@/components/features/agent/agent-panel";

function DashboardHero({ org, role }: { org: string; role: OrgRole | null | undefined }) {
  const { t } = useTranslation(["overview", "agent"]);
  const [open, setOpen] = useState(false);
  const [prompt, setPrompt] = useState("");
  const input = useRef<HTMLInputElement>(null);
  return (
    <section className="flex flex-col items-center gap-4 py-4 md:py-6">
      <div className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3.5 py-1.5 text-xs text-muted">
        <Sparkles className="size-4" aria-hidden="true" />{t("hero.badge")}
      </div>
      <h1 className="text-center text-[28px] leading-9 font-semibold tracking-[-0.5px] md:text-[36px] md:leading-11">{t("hero.title")}</h1>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Button asChild>
          <Link to="/$org/apps/new" params={{ org }}>
            <Plus aria-hidden="true" /> {t("hero.createApp")}
          </Link>
        </Button>
        {role ? (
          <Button type="button" size="sm" variant="secondary" onClick={() => input.current?.focus()}>
            <Sparkles aria-hidden="true" /> {t("hero.askAi")}
          </Button>
        ) : null}
      </div>
      {role ? <>
        <div className="flex w-full max-w-3xl flex-col gap-2">
          <form onSubmit={(event) => { event.preventDefault(); if (prompt.trim()) setOpen(true); }} className="flex min-h-14 items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 shadow-card focus-within:border-line-strong focus-within:ring-2 focus-within:ring-focus">
            <Sparkles className="size-5 shrink-0 text-accent" aria-hidden="true" />
            <div className="relative min-w-0 flex-1">
              <input ref={input} aria-label={t("hero.inputLabel")} value={prompt} onChange={(event) => setPrompt(event.target.value)} className="h-8 w-full min-w-0 bg-transparent text-sm outline-none" />
              {prompt ? null : (
                <span aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center truncate text-sm text-muted">
                  <span className="truncate md:hidden">{t("hero.promptShort")}</span>
                  <span className="hidden truncate md:inline">{t("hero.prompt")}</span>
                </span>
              )}
            </div>
            <Kbd className="hidden shrink-0 md:inline">⌘K</Kbd>
            <Button type="submit" variant="default" disabled={!prompt.trim()} aria-label={t("hero.run")} className="shrink-0 max-md:w-8 max-md:px-0"><span className="hidden md:inline">{t("hero.run")}</span><ArrowUp aria-hidden="true" /></Button>
          </form>
          <div className="flex flex-wrap justify-center gap-2">
            {(["deploy", "logs", "quotas"] as const).map((key) => <button key={key} type="button" onClick={() => { setPrompt(t(`hero.suggestions.${key}`)); input.current?.focus(); }} className="min-h-9 rounded-full border border-line bg-surface px-3 py-1 text-xs text-muted hover:border-line-strong hover:text-text">{t(`hero.suggestions.${key}`)}</button>)}
          </div>
        </div>
        <AgentPanel key={prompt.trim()} org={org} role={role} open={open} onOpenChange={setOpen} initialPrompt={prompt.trim()} />
      </> : null}
    </section>
  );
}

const OVERVIEW_ACTIVITY = 5;

/** An audit action in words: "app.create" reads "App create". */
export function actionWords(action: string): string {
  const words = action.replace(/[._]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function QuickActions({ org, isAdmin, onNewProject }: { org: string; isAdmin: boolean; onNewProject: () => void }) {
  const { t } = useTranslation("overview");
  return (
    <section aria-label={t("quick.label")} className="flex w-full items-center gap-2 sm:w-auto">
      {isAdmin ? (
        <Button variant="secondary" onClick={onNewProject} className="flex-1 sm:flex-none">
          <FolderPlus aria-hidden="true" /> {t("quick.newProject")}
        </Button>
      ) : null}
      <Button asChild className="flex-1 sm:flex-none">
        <Link to="/$org/apps/new" params={{ org }}>
          <Plus aria-hidden="true" /> {t("quick.newApp")}
        </Link>
      </Button>
    </section>
  );
}

const ACCESS_ROW = "flex min-h-11 min-w-0 items-center gap-2 rounded-sm px-1.5 py-2 text-[13px] hover:bg-hover";

function QuickAccess({ org, canSee }: { org: string; canSee: boolean }) {
  const { t } = useTranslation("overview");
  const apps = useApps(org);
  const activity = useRecentActivity(org, canSee, OVERVIEW_ACTIVITY);
  const domains = useQueries({
    queries: (apps.data ?? []).map((app) => ({
      queryKey: ["domains", org, app.slug],
      queryFn: () => api.get<{ items: Domain[] }>(`/orgs/${encodeURIComponent(org)}/apps/${encodeURIComponent(app.slug)}/domains`).then((result) => result.items),
    })),
  });
  const hosts = domains.flatMap((query, index) => (query.data ?? []).map((domain) => ({ ...domain, app: apps.data![index].slug })));
  const pendingDomains = apps.isPending || domains.some((query) => query.isPending);
  const domainError = apps.isError || domains.some((query) => query.isError);
  return (
    <div className="grid min-w-0 gap-6 md:grid-cols-3">
      <section aria-label={t("access.domains")} className="min-w-0">
        <h2 className="pb-2 text-xs font-medium text-muted">{t("access.domains")}{!pendingDomains && !domainError ? <span className="ml-2 rounded-full bg-panel-2 px-2 py-0.5 font-mono text-text">{hosts.length}</span> : null}</h2>
        <div className="divide-y divide-line border-t border-line">
          {pendingDomains ? <Skeleton className="mt-3 h-8" /> : domainError ? <p className="py-3 text-xs text-muted">{t("access.domainsError")}</p> : hosts.length ? hosts.slice(0, 3).map((domain) => <Link key={`${domain.app}/${domain.id}`} to="/$org/apps/$app/domains" params={{ org, app: domain.app }} className={ACCESS_ROW}><Globe className="size-4 shrink-0 text-muted" aria-hidden="true" /><span className="truncate font-mono text-xs">{domain.host}</span><ChevronRight className="ml-auto size-4 shrink-0 text-muted" aria-hidden="true" /></Link>) : <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-2"><span className="text-xs text-muted">{t("access.noDomains")}</span>{apps.data?.length ? <Link to="/$org/apps/$app/domains" params={{ org, app: apps.data[0].slug }} className="inline-flex items-center gap-1 text-xs font-medium text-text hover:underline"><Plus className="size-3.5" aria-hidden="true" />{t("access.addDomain")}</Link> : null}</div>}
        </div>
      </section>
      <section aria-label={t("apps.title")} className="min-w-0">
        <div className="flex items-center justify-between pb-2"><h2 className="text-xs font-medium text-muted">{t("apps.title")}</h2><Link to="/$org/apps" params={{ org }} aria-label={t("projectsGrid.allApps")}><ChevronRight className="size-4 text-muted" /></Link></div>
        <div className="divide-y divide-line border-t border-line">
          {apps.isPending ? <Skeleton className="mt-3 h-8" /> : apps.isError ? <p className="py-3 text-xs text-muted">{t("access.appsError")}</p> : apps.data.length ? apps.data.slice(0, 3).map((app) => <Link key={app.slug} to="/$org/apps/$app" params={{ org, app: app.slug }} className={ACCESS_ROW}><span className={`size-2 shrink-0 rounded-full ${app.status.build_state === "ready" ? "bg-green" : app.status.build_state === "failed" ? "bg-danger" : "bg-tag-yellow-solid"}`} /><span className="truncate">{app.name ?? app.slug}</span><ChevronRight className="ml-auto size-4 shrink-0 text-muted" aria-hidden="true" /></Link>) : <p className="py-3 text-xs text-muted">{t("apps.emptyTitle")}</p>}
        </div>
      </section>
      <section aria-label={t("access.recents")} className="min-w-0">
        <div className="flex items-center justify-between pb-2"><h2 className="text-xs font-medium text-muted">{t("access.recents")}</h2>{canSee ? <Link to="/$org/settings/audit" params={{ org }} aria-label={t("activity.title")}><ChevronRight className="size-4 text-muted" /></Link> : null}</div>
        <div className="divide-y divide-line border-t border-line">
          {!canSee ? <p className="py-3 text-xs text-muted">{t("activity.adminsOnly")}</p> : activity.isPending ? <Skeleton className="mt-3 h-8" /> : activity.isError ? <p className="py-3 text-xs text-muted">{t("activity.error")}</p> : activity.data?.length ? activity.data.slice(0, 3).map((entry) => <Link key={entry.id} to="/$org/settings/audit" params={{ org }} className={ACCESS_ROW}><History className="size-4 shrink-0 text-muted" aria-hidden="true" /><span className="truncate">{actionWords(entry.action)} · {apps.data?.find((app) => app.slug === entry.target || `${app.project}/${app.slug}` === entry.target)?.name ?? entry.target}</span><ChevronRight className="ml-auto size-4 shrink-0 text-muted" aria-hidden="true" /></Link>) : <p className="py-3 text-xs text-muted">{t("activity.emptyTitle")}</p>}
        </div>
      </section>
    </div>
  );
}

function ActivityCard({ org, canSee }: { org: string; canSee: boolean }) {
  const { t } = useTranslation(["overview", "common"]);
  const activity = useRecentActivity(org, canSee, OVERVIEW_ACTIVITY);
  const apps = useApps(org);
  const projects = useProjects(org);
  const members = useMembers(org, canSee);
  const targetName = (target: string): string => {
    const app = apps.data?.find((a) => `${a.project}/${a.slug}` === target || a.slug === target);
    if (app) return app.name ?? app.slug;
    const project = projects.data?.find((p) => p.slug === target);
    if (project) return project.name;
    const member = members.data?.find((m) => m.user.id === target);
    if (member) return member.user.name ?? member.user.email ?? target;
    return target;
  };
  const items: TimelineItem[] = (activity.data ?? []).map((e) => ({
    id: e.id,
    icon: ScrollText,
    title: (
      <>
        {actionWords(e.action)} <span className="break-all text-[13px] text-muted">{targetName(e.target)}</span>
      </>
    ),
    actor: e.actor.name ?? e.actor.email ?? t("activity.system"),
    at: e.at,
  }));
  return (
    <SectionCard
      className="self-start"
      title={t("activity.title")}
      actions={
        canSee ? (
          <Link to="/$org/settings/audit" params={{ org }} className={SMALL_CONTROL}>
            {t("common:viewAll")}
          </Link>
        ) : null
      }
    >
      {!canSee ? (
        <EmptyState variant="permission" title={t("activity.adminsOnly")} />
      ) : activity.isPending ? (
        <div className="flex flex-col gap-3" aria-busy="true">
          <Skeleton className="h-6" />
          <Skeleton className="h-6" />
          <Skeleton className="h-6" />
        </div>
      ) : activity.isError ? (
        <EmptyState variant="error" title={t("activity.error")} onRetry={() => void activity.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState bare entity="audit" icon={ScrollText} title={t("activity.emptyTitle")} description={t("activity.emptyDescription")} />
      ) : (
        <Timeline items={items} />
      )}
    </SectionCard>
  );
}

// The landing page keeps the agent prompt, quick access and project cards in one responsive flow.
export function Dashboard({ org, role }: { org: string; role: OrgRole | null | undefined }) {
  const [createOpen, setCreateOpen] = useState(false);
  const isAdmin = role === "owner" || role === "admin";
  return (
    <div className="flex min-w-0 flex-col gap-6">
      <DashboardHero org={org} role={role} />
      <QuickAccess org={org} canSee={isAdmin} />
      <ProjectsGrid org={org} actions={<QuickActions org={org} isAdmin={isAdmin} onNewProject={() => setCreateOpen(true)} />} />
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
        <ActivityCard org={org} canSee={isAdmin} />
        <QuotaBar org={org} />
      </div>
      {isAdmin ? <CreateProjectDialog org={org} open={createOpen} onOpenChange={setCreateOpen} /> : null}
    </div>
  );
}
