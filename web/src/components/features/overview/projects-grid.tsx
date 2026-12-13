import { Link } from "@tanstack/react-router";
import { useCallback, type ReactNode } from "react";
import { ChevronRight, FolderOpen, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useVersions } from "@/components/features/deployments/use-versions";
import { NoProjects } from "@/components/features/empty/no-projects";
import { QueryError } from "@/components/features/empty/query-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useCreateAppGate } from "@/components/layout/create-app-gate";
import { useAppMenu, useProjectMenu } from "@/components/layout/entity-menus";
import { useContextMenu } from "@/components/ui/context-menu";
import { EntityTile } from "@/components/ui/icon-tile";
import { Skeleton } from "@/components/ui/skeleton";
import { formatDateTime, formatRelative } from "@/lib/format";
import { useApps, useProjects, type AppSummary, type Project } from "@/hooks/orgs";

import { ApiError } from "@/lib/api";

import { BuildBadge } from "./apps-table";
import { FirstChoices } from "./first-choices";
import { isUnprovisioned, ResourceNotice } from "./resource-notice";

const APPS_PER_CARD = 4;

// Environment tone: production reads green, staging amber, anything else grey.
function envVariant(env: string): "success" | "warning" | "default" {
  const e = env.toLowerCase();
  if (e === "prod" || e === "production") return "success";
  if (e === "staging" || e === "stage") return "warning";
  return "default";
}

function LastDeploy({ org, app }: { org: string; app: string }) {
  const { t } = useTranslation("overview");
  const versions = useVersions(org, app);
  if (!versions.data) return <span className="text-muted">{versions.isError ? "—" : ""}</span>;
  const last = versions.data.reduce<(typeof versions.data)[number] | undefined>((latest, version) => !latest || version.version > latest.version ? version : latest, undefined);
  if (!last) return <span className="text-muted">{t("projectsGrid.neverDeployed")}</span>;
  return <span title={formatDateTime(last.created_at)}>{formatRelative(last.created_at)}</span>;
}

function AppRow({ org, app }: { org: string; app: AppSummary }) {
  const appMenu = useAppMenu(org);
  const { t } = useTranslation("overview");
  const menu = useContextMenu(() => appMenu(app));
  return (
    <li className="flex items-center justify-between gap-3 py-2.5" {...menu.bind}>
      <div className="flex min-w-0 items-center gap-2.5">
        <EntityTile kind="app" name={app.slug} />
        <div className="min-w-0">
          <Link
            to="/$org/apps/$app"
            params={{ org, app: app.slug }}
            title={app.status.last_error ?? undefined}
            className="block truncate text-[13px] font-medium text-text hover:underline"
          >
            {app.name ?? app.slug}
          </Link>
          <p className="flex items-center gap-2 text-xs text-muted">
            <span className="font-mono">{app.environment}</span>
            <span className="tabular-nums">{app.live_version !== null ? `v${app.live_version}` : t("appsTable.notLive")}</span>
          </p>
        </div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1 text-xs text-muted">
        <BuildBadge state={app.status.build_state} />
        <LastDeploy org={org} app={app.slug} />
      </div>
      {menu.menu}
    </li>
  );
}

function ProjectCard({ org, project, apps }: { org: string; project: Project; apps: readonly AppSummary[] }) {
  const { t } = useTranslation("overview");
  const shown = apps.slice(0, APPS_PER_CARD);
  const failing = apps.some((a) => a.status.build_state === "failed");
  const projectMenu = useProjectMenu(org);
  const gate = useCreateAppGate(org);
  const menu = useContextMenu(() => projectMenu(project, gate.inProject(project.slug)));
  return (
    <article {...menu.bind} className="flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-surface p-4 shadow-card transition-colors hover:border-line-strong">
      <header className="flex items-center justify-between gap-2">
        <Link
          to="/$org/projects/$p"
          params={{ org, p: project.slug }}
          className="group -m-1.5 flex min-w-0 flex-1 items-center gap-3 rounded-md p-1.5 hover:bg-hover"
        >
          <EntityTile kind="project" name={project.slug} size="md" />
          <div className="min-w-0 flex-1">
            <h3 className="flex items-center gap-1.5 truncate text-[15px] font-medium text-text">
              <span className="truncate">{project.name}</span>
              {failing ? <span className="size-2 shrink-0 rounded-full bg-red-500" role="status" aria-label={t("build.failed")} /> : null}
              <ChevronRight className="size-4 shrink-0 text-muted opacity-0 group-hover:opacity-100" aria-hidden="true" />
            </h3>
            <p className="truncate text-xs text-muted">{t("projectsGrid.appCount", { count: apps.length })}</p>
          </div>
        </Link>
        <div className="flex shrink-0 flex-wrap justify-end gap-1">
          {project.environments.map((e) => (
            <Badge key={e} variant={envVariant(e)}>
              {e}
            </Badge>
          ))}
        </div>
      </header>
      {shown.length === 0 ? (
        <p className="border-t border-line pt-3 text-[13px] text-muted">{t("projectsGrid.noApps")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line border-t border-line">
          {shown.map((a) => (
            <AppRow key={a.slug} org={org} app={a} />
          ))}
        </ul>
      )}
      <footer className="mt-auto flex items-center justify-between gap-2 border-t border-line pt-3">
        <Button asChild size="sm" variant="secondary">
          <Link to="/$org/apps/new" params={{ org }} search={{ project: project.slug }}>
            <Plus aria-hidden="true" /> {t("quick.newApp")}
          </Link>
        </Button>
        {apps.length > shown.length ? (
          <Link to="/$org/projects/$p" params={{ org, p: project.slug }} className="text-xs text-muted hover:text-text">
            {t("projectsGrid.more", { count: apps.length - shown.length })}
          </Link>
        ) : null}
      </footer>
      {menu.menu}
    </article>
  );
}

// ProjectsGrid is the org landing: one card per Project with its Apps, state and last deploy.
// A failed read becomes a compact notice; the heading row and its Create app action stay.
export function ProjectsGrid({ org, actions }: { org: string; actions?: ReactNode }) {
  const { t } = useTranslation("overview");
  const projects = useProjects(org);
  const apps = useApps(org);
  const retryProjects = useCallback(() => void projects.refetch(), [projects]);
  const retryApps = useCallback(() => void apps.refetch(), [apps]);
  const retryBoth = useCallback(() => {
    retryProjects();
    retryApps();
  }, [retryProjects, retryApps]);

  const notFound = [projects.error, apps.error].find((e) => e instanceof ApiError && e.status === 404);
  if (notFound) return <QueryError error={notFound} onRetry={retryBoth} notFoundTitle={t("projects.notFound")} />;
  const failed = projects.isError || apps.isError;
  if (!failed && (projects.isPending || apps.isPending)) {
    return (
      <div className="grid gap-4 md:grid-cols-2" aria-busy="true">
        <Skeleton className="h-64" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  const unprovisioned = [projects.error, apps.error].find(isUnprovisioned);
  const noProjects = projects.data?.length === 0;
  if (noProjects && !apps.isError) return <NoProjects org={org} />;

  return (
    <section aria-label={t("projectsGrid.title")} className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-text">
          <FolderOpen className="size-4 text-muted" aria-hidden="true" /> {t("projectsGrid.title")}
        </h2>
        <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
          <Link to="/$org/apps" params={{ org }} className="text-xs text-muted hover:text-text">
            {t("projectsGrid.allApps")}
          </Link>
          {actions}
        </div>
      </div>
      {unprovisioned ? (
        <ResourceNotice resource={t("projectsGrid.title")} error={unprovisioned} onRetry={retryBoth} />
      ) : (
        <>
          {projects.isError ? <ResourceNotice resource={t("projectsGrid.projects")} error={projects.error} onRetry={retryProjects} /> : null}
          {apps.isError ? <ResourceNotice resource={t("projectsGrid.apps")} error={apps.error} onRetry={retryApps} /> : null}
        </>
      )}
      {apps.data?.length === 0 && !failed ? <FirstChoices org={org} /> : null}
      {projects.data && apps.data ? (
        <div className="grid max-h-[640px] grid-cols-1 items-stretch gap-4 overflow-y-auto md:grid-cols-2">
          {projects.data.map((p) => (
            <ProjectCard key={p.slug} org={org} project={p} apps={apps.data.filter((a) => a.project === p.slug)} />
          ))}
        </div>
      ) : null}
    </section>
  );
}
