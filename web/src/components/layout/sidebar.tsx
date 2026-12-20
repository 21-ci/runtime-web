import { Link, useLocation, useNavigate, useParams } from "@tanstack/react-router";
import { Activity as ActivityIcon, ShieldCheck, Workflow, ArrowLeft, ChartNoAxesColumn, ChevronRight, Database, History, LayoutDashboard, MoreHorizontal, Package, Plus, ScrollText, Search, Settings } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { useAppView } from "@/components/features/app-header/hooks";
import { useIsInstanceAdmin } from "@/components/features/admin/gate";
import { NotificationsButton } from "@/components/features/notices/notifications";
import { CreateProjectDialog } from "@/components/features/org/create-project-dialog";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ContextMenu } from "@/components/ui/context-menu";
import { EntityTile } from "@/components/ui/icon-tile";
import { useApps, useOrgs, useProjects } from "@/hooks/orgs";
import { cn } from "@/lib/utils";

import { AccountMenu } from "./account-menu";
import { useAppMenu, useProjectMenu } from "./entity-menus";
import { useCreateAppGate } from "./create-app-gate";
import { NavGroup, NavLink, NavSub, RailProvider, RailTip, ROW, ROW_ACTIVE, useStoredOpen } from "./nav";
import { APP_CODE, APP_SECTIONS, INSTANCE_SECTIONS, ORG_SETTINGS, orgSectionOf, type AppSection } from "./nav-config";
import { OrgSwitcher } from "./org-switcher";
import { SHORTCUT_LABEL, useShell } from "./shell-context";

// Actions that belong to a row appear with hover and focus, and always where there is no hover.
const ON_HOVER = "opacity-0 transition-opacity duration-[120ms] group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100";

// The app sidebar leads with Code: the editor is where work on an app starts. Tools are the rest.
const SIDEBAR_APP_MAIN: readonly AppSection[] = [APP_SECTIONS[0], APP_CODE, ...APP_SECTIONS.slice(1)];
const SIDEBAR_APP_TOOLS: readonly AppSection[] = [
  { to: "/$org/apps/$app/analytics", labelKey: "appNav.analytics", icon: ChartNoAxesColumn, shortcut: "a" },
  { to: "/$org/apps/$app/data", labelKey: "appNav.data", icon: Database, shortcut: "x" },
  { to: "/$org/apps/$app/dependencies", labelKey: "appNav.dependencies", icon: Package, shortcut: "p" },
];
const APP_SHORTCUTS: readonly AppSection[] = [
  APP_CODE,
  { to: "/$org/apps/$app/deployments", labelKey: "appNav.deployments", icon: History, shortcut: "d" },
  { to: "/$org/apps/$app/logs", labelKey: "appNav.logs", icon: ScrollText, shortcut: "l" },
];

function appActive(section: AppSection, org: string, app: string, pathname: string): boolean {
  const target = section.to.replace("$org", org).replace("$app", app);
  return section.exact
    ? pathname.replace(/\/$/, "") === target
    : pathname.startsWith(target) || (section.also ?? []).some((extra) => pathname.startsWith(`/${org}/apps/${app}${extra}`));
}

// Sidebar is the console's navigation: the org switcher and search on top, the pages of the
// current scope in the middle, the account at the bottom. One tree serves the desktop sidebar,
// its collapsed rail (`rail`) and the phone sheet.
export function Sidebar({ org, rail, onNavigate }: { org: string | null; rail: boolean; onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const { app } = useParams({ strict: false }) as { app?: string };
  const isAdmin = useIsInstanceAdmin();
  const listed = Boolean(org && app && app !== "new");
  const view = useAppView(org ?? "", app ?? "", listed);

  return (
    <RailProvider>
      <div className="flex h-full min-h-0 flex-col" onClick={(event) => {
        if ((event.target as HTMLElement).closest("a")) onNavigate?.();
      }}>
        <div className={cn("flex h-14 shrink-0 items-center", rail ? "flex-col justify-center gap-1" : "gap-1 px-2", onNavigate && "pe-10")}>
          {org ? <OrgSwitcher org={org} rail={rail} /> : null}
          <NotificationsButton rail={rail} />
        </div>
        <div className={rail ? "shrink-0" : "shrink-0 px-2"}>
          <SearchField rail={rail} />
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-2">
          {org ? (
            listed && !view.isError ? (
              <AppNav org={org} app={app ?? ""} rail={rail} pathname={pathname} />
            ) : (
              <OrgNav org={org} rail={rail} pathname={pathname} instance={isAdmin} />
            )
          ) : null}
        </div>
        <div className={cn("shrink-0 border-t border-line", rail ? null : "px-2")}>
          <AccountMenu rail={rail} />
        </div>
      </div>
    </RailProvider>
  );
}

function SearchField({ rail }: { rail: boolean }) {
  const { setPaletteOpen } = useShell();
  const { t } = useTranslation("shell");
  const label = t("top.search");
  return (
    <RailTip rail={rail} label={`${label} (${SHORTCUT_LABEL})`}>
      <button
        type="button"
        aria-label={label}
        onClick={() => setPaletteOpen(true)}
        className={cn(
          "flex shrink-0 cursor-pointer items-center gap-2 rounded-md border border-line bg-field text-[13px] text-muted outline-none transition-colors duration-[120ms] hover:border-line-strong hover:text-text focus-visible:ring-2 focus-visible:ring-focus",
          rail ? "mx-auto size-9 justify-center" : "h-9 w-full px-2.5",
        )}
      >
        <Search aria-hidden="true" className="size-4 shrink-0" />
        {rail ? null : <span className="min-w-0 flex-1 truncate text-start">{t("sidebar.search")}</span>}
        {rail ? null : (
          <kbd aria-hidden="true" className="hidden rounded border border-line bg-panel-2 px-1 font-mono text-[11px] sm:block">
            {SHORTCUT_LABEL}
          </kbd>
        )}
      </button>
    </RailTip>
  );
}

// OrgNav is the organization's pages, its projects and, for instance admins, the instance's pages.
// Settings is also a fold: its sections open under it.
function OrgNav({ org, rail, pathname, instance }: { org: string; rail: boolean; pathname: string; instance: boolean }) {
  const { t } = useTranslation("shell");
  const section = orgSectionOf(pathname);
  const inSettings = section === "settings";
  // Opening a settings page opens the fold with it, whatever the user folded before.
  const [settingsStored, , setSettingsStored] = useStoredOpen(`settings.${org}`, inSettings);
  const settingsOpen = settingsStored || inSettings;
  const insight = /^\/[^/]+\/(board|metrics|security)$/.exec(pathname.replace(/\/$/, ""))?.[1];
  return (
    <>
      <nav aria-label={t("nav.organization")} className="flex flex-col gap-1">
        <NavLink to="/$org" params={{ org }} active={section === "projects" && !insight} icon={LayoutDashboard} rail={rail} label={t("nav.overview")} />
        <NavLink to="/$org/board" params={{ org }} active={insight === "board"} icon={Workflow} rail={rail} label={t("nav.board")} />
        <NavLink to="/$org/metrics" params={{ org }} active={insight === "metrics"} icon={ActivityIcon} rail={rail} label={t("nav.metrics")} />
        <NavLink to="/$org/security" params={{ org }} active={insight === "security"} icon={ShieldCheck} rail={rail} label={t("nav.security")} />
        <NavLink to="/$org/settings/audit" params={{ org }} active={section === "activity"} icon={ActivityIcon} rail={rail} label={t("nav.activity")} />
        <div className="relative">
          <NavLink to="/$org/settings/general" params={{ org }} active={inSettings} icon={Settings} rail={rail} label={t("nav.settings")} className={rail ? undefined : "pe-9"} />
          {rail ? null : (
            <button
              type="button"
              aria-expanded={settingsOpen}
              aria-label={t("nav.settingsSections")}
              onClick={() => setSettingsStored(!settingsOpen)}
              className="absolute end-1 top-1/2 grid size-6 -translate-y-1/2 cursor-pointer place-items-center rounded-md text-faint outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-focus"
            >
              <ChevronRight aria-hidden="true" className={cn("size-3.5 transition-transform duration-[140ms]", settingsOpen && "rotate-90")} />
            </button>
          )}
        </div>
      </nav>
      {settingsOpen && !rail ? (
        <nav aria-label={t("nav.settingsSections")} className="-mt-3.5">
          <NavSub>
            {ORG_SETTINGS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                params={{ org }}
                active={pathname.replace(/\/$/, "") === item.to.replace("$org", org)}
                rail={false}
                label={t(item.labelKey)}
              />
            ))}
          </NavSub>
        </nav>
      ) : null}
      <ProjectTree org={org} rail={rail} pathname={pathname} />
      {instance ? <InstanceNav rail={rail} /> : null}
    </>
  );
}

// ProjectTree is every project with its apps under it. The whole tree, and each project, folds.
function ProjectTree({ org, rail, pathname }: { org: string; rail: boolean; pathname: string }) {
  const { t } = useTranslation("shell");
  const projects = useProjects(org);
  const apps = useApps(org);
  const orgs = useOrgs();
  const gate = useCreateAppGate(org);
  const [treeOpen, toggleTree] = useStoredOpen(`projects.${org}`, true);
  const [createOpen, setCreateOpen] = useState(false);
  const list = projects.data ?? [];
  // Creating a project is the org-admin rule the ⌘K menu uses.
  const role = orgs.data?.find((o) => o.slug === org)?.role;
  const canCreateProject = role === "owner" || role === "admin";

  const newProject = canCreateProject ? (
    <>
      <RailTip rail={rail} label={t("sidebar.newProject")}>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("sidebar.newProject")}
          title={t("sidebar.newProject")}
          className={rail ? "w-full" : "text-muted"}
          onClick={() => setCreateOpen(true)}
        >
          <Plus aria-hidden="true" />
        </Button>
      </RailTip>
      <CreateProjectDialog org={org} open={createOpen} onOpenChange={setCreateOpen} />
    </>
  ) : null;

  if (rail) {
    return (
      <div className="flex flex-col gap-1">
        {list.map((project) => (
          <RailTip key={project.slug} rail label={project.name}>
            <Link
              to="/$org/projects/$p"
              params={{ org, p: project.slug }}
              aria-current={isProjectPage(org, project.slug, pathname) ? "page" : undefined}
              className={cn(ROW, "justify-center px-0", isProjectPage(org, project.slug, pathname) && ROW_ACTIVE)}
            >
              <EntityTile kind="project" name={project.name} />
              <span className="sr-only">{project.name}</span>
            </Link>
          </RailTip>
        ))}
        {newProject}
      </div>
    );
  }

  return (
    <NavGroup label={t("nav.projects")} rail={false} open={treeOpen} onToggle={toggleTree} action={newProject}>
      {!projects.isPending && list.length === 0 ? <p className="px-2 text-[12px] text-muted">{t("sidebar.noProjects")}</p> : null}
      {list.map((project) => (
        <ProjectRow
          key={project.slug}
          org={org}
          project={project}
          apps={(apps.data ?? []).filter((item) => item.project === project.slug)}
          pathname={pathname}
          canCreateApp={gate.inProject(project.slug)}
        />
      ))}
      {projects.isError ? <p className="px-2 text-[12px] text-danger-text">{t("sidebar.projectsFailed")}</p> : null}
    </NavGroup>
  );
}

const isProjectPage = (org: string, slug: string, pathname: string) => pathname.replace(/\/$/, "") === `/${org}/projects/${slug}`;

function ProjectRow({ org, project, apps, pathname, canCreateApp }: { org: string; project: { slug: string; name: string }; apps: { slug: string; name: string | null; status: { build_state: string } }[]; pathname: string; canCreateApp: boolean }) {
  const { t } = useTranslation("shell");
  const [open, toggle] = useStoredOpen(`project.${org}.${project.slug}`, true);
  const here = isProjectPage(org, project.slug, pathname);
  const projectMenu = useProjectMenu(org);
  return (
    <div>
      <ContextMenu items={() => projectMenu(project, canCreateApp)}>
      <div className="group relative">
        {apps.length > 0 ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={t(open ? "sidebar.collapseProject" : "sidebar.expandProject", { name: project.name })}
            onClick={toggle}
            className="absolute start-0.5 top-1/2 z-10 grid size-6 -translate-y-1/2 cursor-pointer place-items-center rounded-md text-faint outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-focus"
          >
            <ChevronRight aria-hidden="true" className={cn("size-3.5 transition-transform duration-[140ms]", open && "rotate-90")} />
          </button>
        ) : null}
        <Link to="/$org/projects/$p" params={{ org, p: project.slug }} aria-current={here ? "page" : undefined} className={cn(ROW, apps.length > 0 && "ps-7", canCreateApp && "pe-8", here && ROW_ACTIVE)}>
          <EntityTile kind="project" name={project.name} />
          <span className="min-w-0 flex-1 truncate">{project.name}</span>
        </Link>
        {canCreateApp ? (
          <Link
            to="/$org/apps/new"
            params={{ org }}
            search={{ project: project.slug }}
            aria-label={t("sidebar.newAppIn", { name: project.name })}
            title={t("sidebar.newAppIn", { name: project.name })}
            className={cn("absolute end-1 top-1/2 grid size-6 -translate-y-1/2 place-items-center rounded-md text-muted hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-focus", ON_HOVER)}
          >
            <Plus aria-hidden="true" className="size-3.5" />
          </Link>
        ) : null}
      </div>
      </ContextMenu>
      {open && apps.length > 0 ? (
        <NavSub>
          {apps.map((item) => (
            <AppRow key={item.slug} org={org} app={item} pathname={pathname} />
          ))}
        </NavSub>
      ) : null}
    </div>
  );
}

// AppRow is one app under its project. Its menu holds the pages people open most.
function AppRow({ org, app, pathname }: { org: string; app: { slug: string; name: string | null; status: { build_state: string } }; pathname: string }) {
  const { t } = useTranslation("shell");
  const navigate = useNavigate();
  const name = app.name ?? app.slug;
  const base = `/${org}/apps/${app.slug}`;
  const here = pathname.replace(/\/$/, "") === base || pathname.startsWith(`${base}/`);
  const appMenu = useAppMenu(org);
  return (
    <ContextMenu items={() => appMenu(app)}>
    <div className="group relative">
      <Link to="/$org/apps/$app" params={{ org, app: app.slug }} aria-current={here ? "page" : undefined} className={cn(ROW, "pe-8", here && ROW_ACTIVE)}>
        <EntityTile kind="app" name={name} />
        <span className="min-w-0 flex-1 truncate">{name}</span>
        <span aria-hidden="true" className={cn("me-5 size-1.5 shrink-0 rounded-full", buildDotOf(app.status.build_state))} />
      </Link>
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={t("sidebar.moreFor", { name })}
          className={cn(
            "absolute end-1 top-1/2 grid size-6 -translate-y-1/2 cursor-pointer place-items-center rounded-md text-muted outline-none hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-focus data-[state=open]:bg-hover data-[state=open]:text-text",
            ON_HOVER,
            here && "opacity-100",
          )}
        >
          <MoreHorizontal aria-hidden="true" className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="right" sideOffset={4} className="w-[180px]">
          {APP_SHORTCUTS.map((s) => (
            <DropdownMenuItem key={s.to} onSelect={() => void navigate({ to: s.to as "/$org/apps/$app", params: { org, app: app.slug } })}>
              <s.icon aria-hidden="true" />
              {t(s.labelKey)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    </ContextMenu>
  );
}

// A dot for the app's build state, the same colours the status badges use.
function buildDotOf(state: string): string {
  if (state === "ready") return "bg-tag-green-solid";
  if (state === "failed") return "bg-tag-red-solid";
  if (state === "building" || state === "pending") return "bg-tag-yellow-solid";
  return "bg-tag-gray-solid";
}

// AppNav replaces the organization's pages while the user is inside an app.
function AppNav({ org, app, rail, pathname }: { org: string; app: string; rail: boolean; pathname: string }) {
  const { t } = useTranslation("shell");
  const view = useAppView(org, app);
  const projects = useProjects(org);
  const name = view.data?.name ?? app;
  const project = view.data ? projects.data?.find((p) => p.slug === view.data?.project) : undefined;
  const toolActive = SIDEBAR_APP_TOOLS.some((s) => appActive(s, org, app, pathname));
  const [toolsStored, , setToolsStored] = useStoredOpen("appTools", true);
  const toolsOpen = toolsStored || toolActive;
  const link = (s: AppSection) => <NavLink key={s.to} to={s.to} params={{ org, app }} active={appActive(s, org, app, pathname)} icon={s.icon} rail={rail} label={t(s.labelKey)} />;
  return (
    <>
      <NavLink to="/$org" params={{ org }} icon={ArrowLeft} rail={rail} label={t("nav.allProjects")} />
      <RailTip rail={rail} label={name}>
        <div className={cn("flex min-w-0 items-center gap-2", rail ? "justify-center py-1" : "px-2 py-1.5")}>
          <EntityTile kind="app" name={name} size="md" />
          {rail ? null : (
            <span className="grid min-w-0 leading-tight">
              <span className="truncate text-sm font-semibold text-text">{name}</span>
              {project ? <span className="truncate text-[12px] text-muted">{project.name}</span> : null}
            </span>
          )}
        </div>
      </RailTip>
      <nav aria-label={t("nav.appNavigation")} className="flex flex-col gap-1">
        {SIDEBAR_APP_MAIN.map(link)}
      </nav>
      <NavGroup label={t("appNav.tools")} rail={rail} open={toolsOpen} onToggle={() => setToolsStored(!toolsOpen)}>
        {SIDEBAR_APP_TOOLS.map(link)}
      </NavGroup>
    </>
  );
}

// The instance pages sit in their own group for instance admins; the organization's pages stay above.
function InstanceNav({ rail }: { rail: boolean }) {
  const { t } = useTranslation("shell");
  const { pathname } = useLocation();
  const inAdmin = pathname.startsWith("/admin");
  // Instance admins see the group open on every page, the way the rest of the sidebar's groups open.
  const [stored, , setStored] = useStoredOpen("instance", true);
  const open = stored || inAdmin;
  return (
    <NavGroup label={t("instance.title")} rail={rail} open={open} onToggle={() => setStored(!open)}>
      {INSTANCE_SECTIONS.map((s) => (
        <NavLink key={s.to} to={s.to} active={pathname.startsWith(s.to)} icon={s.icon} rail={rail} label={t(s.labelKey)} />
      ))}
    </NavGroup>
  );
}
