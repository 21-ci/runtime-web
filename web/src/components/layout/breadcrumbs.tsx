import { Link, useLocation, useParams } from "@tanstack/react-router";
import { Boxes, FolderOpen, Server } from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import { useApps, useOrgs, useProjects } from "@/hooks/orgs";
import { useAppView } from "@/components/features/app-header/hooks";
import { setPageTitle } from "@/lib/document-title";
import { cn } from "@/lib/utils";
import { INSTANCE_SECTIONS } from "./nav-config";
import { OrgAvatar, OrgSwitcher } from "./org-switcher";

const CRUMB =
  "flex min-w-0 items-center gap-1.5 truncate rounded-md px-1.5 py-1 text-text outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus";

// SECTION_TITLE names the page for the tab title by the route's last segment (keys in `shell`).
const SECTION_TITLE: Record<string, string> = {
  overview: "appNav.overview",
  deployments: "appNav.deployments",
  logs: "appNav.logs",
  settings: "appNav.settings",
  env: "appSettings.env",
  domains: "appSettings.domains",
  triggers: "appSettings.triggers",
  branches: "appSettings.git",
  code: "appNav.code",
  data: "appNav.data",
  analytics: "appNav.analytics",
  members: "nav.members",
  tokens: "nav.tokens",
  usage: "orgNav.usage",
  general: "nav.settings",
  alerts: "nav.alerts",
  audit: "nav.auditLog",
  new: "palette.newApp",
  apps: "nav.apps",
};

function useSectionTitle(scope: string[], pathname: string) {
  const { t } = useTranslation("shell");
  const segments = pathname.replace(/\/$/, "").split("/").filter(Boolean);
  const lastSeg = segments[segments.length - 1] ?? "";
  const key = SECTION_TITLE[lastSeg];
  const section = key ? t(key as "nav.projects") : segments.length <= 1 ? t("nav.projects") : "";
  const joined = [section, ...scope].filter(Boolean).join("\u0000");
  useEffect(() => {
    setPageTitle(joined.split("\u0000").filter(Boolean));
  }, [joined]);
}

// Slash is the Vercel-style separator between scopes.
function Slash() {
  return (
    <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 shrink-0 text-line-strong" fill="none">
      <path d="M10.5 2.5 5.5 13.5" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  );
}

// Breadcrumbs is the scope path of the top bar: org (with the org switcher) / project / app on org
// routes, Instance on instance-admin pages. Each crumb names its kind for screen readers, since an
// org and a project are often both called "Default".
export function Breadcrumbs({ org }: { org: string | null }) {
  const { pathname } = useLocation();
  if (pathname === "/admin" || pathname.startsWith("/admin/")) return <InstanceCrumbs org={org} />;
  if (!org) return <div className="flex-1" />;
  return <OrgCrumbs org={org} />;
}

function InstanceCrumbs({ org }: { org: string | null }) {
  const { t } = useTranslation("shell");
  const orgs = useOrgs();
  const orgName = org ? (orgs.data?.find((o) => o.slug === org)?.name ?? org) : null;
  const { pathname } = useLocation();
  const section = INSTANCE_SECTIONS.find((s) => pathname.startsWith(s.to));
  const sectionLabel = section ? t(section.labelKey) : "";
  useEffect(() => {
    setPageTitle([sectionLabel, t("instance.title")].filter(Boolean));
  }, [sectionLabel, t]);
  return (
    <nav aria-label={t("breadcrumb.label")} className="min-w-0 flex-1">
      <ol className="flex min-w-0 items-center gap-0.5 text-sm">
        {org && orgName ? (
          <li className="hidden min-w-0 items-center sm:flex">
            <Link to="/$org" params={{ org }} className={cn(CRUMB, "text-muted hover:text-text")}>
              <OrgAvatar name={orgName} className="size-5" />
              <span className="sr-only">{t("nav.organization")}: </span>
              <span className="truncate">{orgName}</span>
            </Link>
            <Slash />
          </li>
        ) : null}
        <li className="flex min-w-0 items-center">
          <span className={cn(CRUMB, "font-medium hover:bg-transparent")} aria-current="page">
            <Server aria-hidden="true" className="size-4 shrink-0 text-muted" />
            {t("instance.title")}
          </span>
        </li>
      </ol>
    </nav>
  );
}

// OrgCrumbs takes an app's project from the app itself, so it does not wait for the whole apps list.
function OrgCrumbs({ org }: { org: string }) {
  const params = useParams({ strict: false }) as { p?: string; app?: string };
  const { pathname } = useLocation();
  const orgs = useOrgs();
  const projects = useProjects(org);
  const apps = useApps(org);
  const listed = params.app && params.app !== "new" ? params.app : undefined;
  const view = useAppView(org, listed ?? "", listed !== undefined);

  const orgName = orgs.data?.find((o) => o.slug === org)?.name ?? org;
  const app = listed ? ((apps.data ?? []).find((a) => a.slug === listed) ?? view.data) : undefined;
  // A slug neither the list nor the app itself knows is no app: it gets no crumb of its own.
  const appSlug = !app && view.isError ? undefined : listed;
  const projectSlug = params.p ?? app?.project;
  const project = projectSlug ? (projects.data ?? []).find((p) => p.slug === projectSlug) : undefined;
  const appLabel = appSlug ? (app?.name ?? appSlug) : undefined;

  const { t } = useTranslation("shell");
  const appRoot = appSlug ? `/${org}/apps/${appSlug}` : "";
  const here = pathname.replace(/\/$/, "");
  const last = appLabel ? (here === appRoot ? "app" : "subpage") : projectSlug ? "project" : "org";
  useSectionTitle(appLabel ? [appLabel] : project || projectSlug ? [project?.name ?? projectSlug ?? ""] : [orgName], here === appRoot ? `${here}/overview` : pathname);

  return (
    <nav aria-label={t("breadcrumb.label")} className="min-w-0 flex-1">
      <ol className="flex min-w-0 items-center gap-0.5 text-sm">
        <li className={cn("min-w-0 items-center", appLabel ? "hidden sm:flex" : "flex")}>
          <Link
            to="/$org"
            params={{ org }}
            aria-current={last === "org" && here === `/${org}` ? "page" : undefined}
            className={cn(CRUMB, "font-medium")}
          >
            <OrgAvatar name={orgName} className="size-5" />
            <span className="sr-only">{t("nav.organization")}: </span>
            <span className="truncate">{orgName}</span>
          </Link>
          <OrgSwitcher org={org} />
        </li>
        {projectSlug ? (
          <li className="hidden min-w-0 items-center md:flex">
            <Slash />
            {last === "project" ? (
              <span className={cn(CRUMB, "hover:bg-transparent")} aria-current="page">
                <FolderOpen aria-hidden="true" className="size-4 shrink-0 text-muted" />
                <span className="sr-only">{t("nav.project")}: </span>
                <span className="truncate">{project?.name ?? projectSlug}</span>
              </span>
            ) : (
              <Link to="/$org/projects/$p" params={{ org, p: projectSlug }} className={cn(CRUMB, "text-muted hover:text-text")}>
                <FolderOpen aria-hidden="true" className="size-4 shrink-0" />
                <span className="sr-only">{t("nav.project")}: </span>
                <span className="truncate">{project?.name ?? projectSlug}</span>
              </Link>
            )}
          </li>
        ) : null}
        {appLabel && appSlug ? (
          <li className="flex min-w-0 items-center">
            <span className="hidden sm:contents"><Slash /></span>
            {last === "app" ? (
              <span className={cn(CRUMB, "font-medium hover:bg-transparent")} aria-current="page">
                <Boxes aria-hidden="true" className="size-4 shrink-0 text-muted" />
                <span className="sr-only">{t("nav.app")}: </span>
                <span className="truncate">{appLabel}</span>
              </span>
            ) : (
              <Link to="/$org/apps/$app" params={{ org, app: appSlug }} className={cn(CRUMB, "font-medium")}>
                <Boxes aria-hidden="true" className="size-4 shrink-0 text-muted" />
                <span className="sr-only">{t("nav.app")}: </span>
                <span className="truncate">{appLabel}</span>
              </Link>
            )}
          </li>
        ) : null}
      </ol>
    </nav>
  );
}
