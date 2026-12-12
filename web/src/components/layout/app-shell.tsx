import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useMatches, useParams } from "@tanstack/react-router";
import { ArrowLeft, Box, FolderOpen, Menu, Search, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useBranding } from "@/components/features/branding/hooks";
import { defaultIcon } from "@/components/features/branding/brand";
import { Button } from "@/components/ui/button";
import { applyTheme, readTheme, subscribeSystemTheme, writeTheme, type Theme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { AgentButton } from "@/components/features/agent/agent-panel";
import { useAppView } from "@/components/features/app-header/hooks";
import { NoticesPopup } from "@/components/features/notices/notices-popup";
import { useApps, useOrgs, useProjects } from "@/hooks/orgs";
import { useIsInstanceAdmin } from "@/components/features/admin/gate";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { IconTile, hueFor } from "@/components/ui/icon-tile";
import { AccountMenu } from "./account-menu";
import { Breadcrumbs } from "./breadcrumbs";
import { CommandMenu } from "./command-menu";
import { OnboardingGateSlot } from "./preferences-slot";
import { APP_SECTIONS, APP_TOOLS, INSTANCE_SECTIONS, ORG_SECTIONS, ORG_SETTINGS, orgSectionOf, type AppSection } from "./nav-config";
import { SHORTCUT_LABEL, ShellContext, useShell, type ShellState } from "./shell-context";

// Routes opt out of the centred page column (editor-like pages) with staticData.fullBleed.
declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    fullBleed?: boolean;
  }
}

// The signed-in frame shares one desktop sidebar and a mobile navigation sheet across scopes.
export function AppShell({ org, children }: { org: string | null; children: ReactNode }) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const [theme, setThemeState] = useState<Theme>(() => readTheme());
  const matches = useMatches();
  const fullBleed = matches.some((m) => m.staticData?.fullBleed === true);
  const { t } = useTranslation("shell");
  const orgs = useOrgs();
  const role = org ? orgs.data?.find((o) => o.slug === org)?.role : null;

  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system") return;
    // "System" follows OS scheme changes for as long as the shell is mounted.
    return subscribeSystemTheme(() => applyTheme("system"));
  }, [theme]);

  const setTheme = useCallback((next: Theme) => {
    writeTheme(next);
    setThemeState(next);
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const shell = useMemo<ShellState>(() => ({ paletteOpen, setPaletteOpen, theme, setTheme }), [paletteOpen, theme, setTheme]);

  return (
    <ShellContext.Provider value={shell}>
      <OnboardingGateSlot>
      <div className="flex min-h-dvh bg-bg text-text">
        <aside className="sticky top-0 hidden h-dvh w-[240px] shrink-0 flex-col border-r border-line bg-surface md:flex">
          <Sidebar org={org} />
        </aside>
        <Sheet open={navigationOpen} onOpenChange={setNavigationOpen}>
          <SheetContent
            side="left"
            className="w-72 gap-0 bg-surface p-0"
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              // The sheet has no Radix trigger: hand focus back to the header button that opened it.
              event.preventDefault();
              menuButton.current?.focus();
            }}
          >
            <SheetTitle className="sr-only">{t("top.navigation")}</SheetTitle>
            <Sidebar org={org} onNavigate={() => setNavigationOpen(false)} />
          </SheetContent>
        </Sheet>
        <div className="flex min-w-0 flex-1 flex-col">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-surface-2 focus:px-3 focus:py-2 focus:shadow-menu"
        >
          {t("top.skipToContent")}
        </a>

        <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-1 border-b border-line bg-surface px-2 md:gap-2 md:px-6">
          <Button ref={menuButton} variant="ghost" size="icon" className="md:hidden" aria-label={t("top.openNavigation")} onClick={() => setNavigationOpen(true)}>
            <Menu aria-hidden="true" />
          </Button>
          <Breadcrumbs org={org} />
          {org ? <SearchButton /> : null}
          {org && role ? <AgentButton org={org} role={role} /> : null}
          <NoticesPopup />
          <AccountMenu />
        </header>

        <main id="main" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">
          {fullBleed ? children : <PageBody>{children}</PageBody>}
        </main>

        {org ? <CommandMenu org={org} /> : null}
        </div>
      </div>
      </OnboardingGateSlot>
    </ShellContext.Provider>
  );
}

// BrandMark is the product icon (the uploaded one, else the bundled mark); it leads home.
function BrandMark() {
  const { data } = useBranding();
  const { t } = useTranslation("shell");
  return (
    <Link
      to="/"
      data-testid="shell-brand"
      aria-label={t("top.home")}
      className="grid size-9 shrink-0 place-items-center rounded-md outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus max-md:size-11"
    >
      <img src={data?.icon_url ?? defaultIcon()} alt="" className="size-6 rounded-[5px] object-contain" />
    </Link>
  );
}

// SearchButton opens ⌘K: a search field look from md up, an icon below.
function SearchButton() {
  const { setPaletteOpen } = useShell();
  const { t } = useTranslation("shell");
  return (
    <button
      type="button"
      aria-label={t("top.search")}
      onClick={() => setPaletteOpen(true)}
      className="flex size-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-md text-sm text-muted outline-none transition-colors duration-[120ms] hover:text-text focus-visible:ring-2 focus-visible:ring-focus md:h-8 md:w-full md:max-w-60 md:justify-start md:border md:border-line md:bg-panel md:px-2.5 md:hover:border-line-strong"
    >
      <Search aria-hidden="true" className="size-4" />
      <span className="hidden flex-1 text-left md:block">{t("top.search")}</span>
      <kbd aria-hidden="true" className="hidden rounded border border-line bg-panel-2 px-1 font-mono text-[11px] md:block">{SHORTCUT_LABEL}</kbd>
    </button>
  );
}

function Sidebar({ org: shellOrg, onNavigate }: { org: string | null; onNavigate?: () => void }) {
  const { t } = useTranslation("shell");
  const { pathname } = useLocation();
  // Instance pages sit outside any org: the sidebar shows the instance, with a way back to the org.
  const inAdmin = pathname === "/admin" || pathname.startsWith("/admin/");
  const org = inAdmin ? null : shellOrg;
  const { app } = useParams({ strict: false }) as { app?: string };
  const isAdmin = useIsInstanceAdmin();
  const orgs = useOrgs();
  const orgName = orgs.data?.find((item) => item.slug === org)?.name ?? org;
  const appView = useAppView(org ?? "", app ?? "", Boolean(org && app && app !== "new"));
  const isApp = app && app !== "new" && Boolean(appView.data);
  const row = "flex min-h-9 items-center gap-2 rounded-md px-2.5 text-[13px] text-muted transition-colors hover:bg-hover hover:text-text focus-visible:ring-2 focus-visible:ring-focus";
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-line px-3">
        <BrandMark />
        <span className="text-sm font-semibold">Runtime Web</span>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-3" onClick={(event) => {
        if ((event.target as HTMLElement).closest("a")) onNavigate?.();
      }}>
        {isAdmin ? <ScopeSwitch inAdmin={inAdmin} org={shellOrg} /> : null}
        {org ? <div className="flex items-center gap-2 rounded-md border border-line p-2"><span className="min-w-0 flex-1 truncate text-sm font-medium">{orgName}</span></div> : null}
        {isApp && org ? (
          <>
            <Link to="/$org" params={{ org }} className={row}><ArrowLeft className="size-4" />{t("nav.allProjects")}</Link>
            <div className="flex items-center gap-3 border-y border-line py-4">
              <IconTile icon={Box} hue={hueFor(app)} size="md" />
              <span className="truncate text-sm font-semibold">{app}</span>
            </div>
            <nav aria-label={t("nav.appNavigation")} className="flex flex-col gap-1">
              {APP_SECTIONS.map((section) => <AppLink key={section.to} section={section} org={org} app={app} pathname={pathname} row={row} />)}
              <div role="group" aria-label={t("appNav.tools")} className="mt-2 flex flex-col gap-1 border-t border-line pt-3">
                <p aria-hidden="true" className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted">{t("appNav.tools")}</p>
                {APP_TOOLS.map((section) => <AppLink key={section.to} section={section} org={org} app={app} pathname={pathname} row={row} />)}
              </div>
            </nav>
          </>
        ) : org ? (
          <>
            <nav aria-label={t("nav.organization")} className="flex flex-col gap-1">
              {ORG_SECTIONS.map((item) => {
                const active = orgSectionOf(pathname) === item.match;
                return <Link key={item.to} to={item.to} params={{ org }} aria-current={active ? "page" : undefined} className={cn(row, active && "bg-panel font-medium text-text")}>{t(item.labelKey)}</Link>;
              })}
            </nav>
            {orgSectionOf(pathname) === "settings" ? (
              <nav aria-label={t("nav.settingsSections")} className="ml-3 flex flex-col gap-1 border-l border-line pl-2">
                {ORG_SETTINGS.map((item) => {
                  const active = pathname.replace(/\/$/, "") === item.to.replace("$org", org);
                  return <Link key={item.to} to={item.to} params={{ org }} aria-current={active ? "page" : undefined} className={cn(row, active && "bg-panel font-medium text-text")}>{t(item.labelKey)}</Link>;
                })}
              </nav>
            ) : null}
            <ProjectLinks org={org} row={row} pathname={pathname} />
          </>
        ) : null}
        {isAdmin && inAdmin ? (
          <nav aria-label={t("instance.title")} className="flex flex-col gap-1">
            {INSTANCE_SECTIONS.map((section) => <Link key={section.to} to={section.to} aria-current={pathname.startsWith(section.to) ? "page" : undefined} className={cn(row, pathname.startsWith(section.to) && "bg-panel font-medium text-text")}><section.icon className="size-4" />{t(section.labelKey)}</Link>)}
          </nav>
        ) : null}
      </div>
      <Link to="/me/security" className={cn(row, "m-3 border-t border-line pt-3")}><ShieldCheck className="size-4" />{t("nav.accountSecurity")}</Link>
    </div>
  );
}

// ScopeSwitch is the explicit Organization / Instance switch. It renders for instance admins only;
// the API still authorizes every admin call.
function ScopeSwitch({ inAdmin, org }: { inAdmin: boolean; org: string | null }) {
  const { t } = useTranslation("shell");
  const seg = "flex min-h-9 flex-1 items-center justify-center rounded px-2 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-focus";
  const on = "bg-panel font-medium text-text";
  const off = "text-muted hover:bg-hover hover:text-text";
  return (
    <div className="flex gap-1 rounded-md border border-line p-0.5">
      {org ? (
        <Link to="/$org" params={{ org }} aria-current={inAdmin ? undefined : "page"} className={cn(seg, inAdmin ? off : on)}>{t("nav.organization")}</Link>
      ) : (
        <Link to="/" aria-current={inAdmin ? undefined : "page"} className={cn(seg, inAdmin ? off : on)}>{t("nav.organization")}</Link>
      )}
      <Link to="/admin/runtime" aria-current={inAdmin ? "page" : undefined} className={cn(seg, inAdmin ? on : off)}>{t("instance.title")}</Link>
    </div>
  );
}

function AppLink({ section, org, app, pathname, row }: { section: AppSection; org: string; app: string; pathname: string; row: string }) {
  const { t } = useTranslation("shell");
  const target = section.to.replace("$org", org).replace("$app", app);
  const active = section.exact
    ? pathname.replace(/\/$/, "") === target
    : pathname.startsWith(target) || (section.also ?? []).some((extra) => pathname.startsWith(`/${org}/apps/${app}${extra}`));
  return (
    <Link to={section.to} params={{ org, app }} aria-current={active ? "page" : undefined} className={cn(row, active && "bg-panel font-medium text-text")}>
      <section.icon className="size-4" />{t(section.labelKey)}
    </Link>
  );
}

function ProjectLinks({ org, row, pathname }: { org: string; row: string; pathname: string }) {
  const projects = useProjects(org);
  const apps = useApps(org);
  const { t } = useTranslation("shell");
  return (
    <nav aria-label={t("nav.projects")} className="flex flex-col gap-1 border-t border-line pt-3">
      <p className="px-2.5 pb-1 text-[11px] font-medium uppercase tracking-wider text-muted">{t("nav.projects")}</p>
      {projects.data?.map((project) => <div key={project.slug}>
        <Link to="/$org/projects/$p" params={{ org, p: project.slug }} className={cn(row, pathname.endsWith(`/projects/${project.slug}`) && "bg-panel text-text")}>
          <IconTile icon={FolderOpen} hue={hueFor(project.name)} size="xs" /> <span className="truncate">{project.name}</span>
        </Link>
        {apps.data?.filter((item) => item.project === project.slug).map((item) => <Link key={item.slug} to="/$org/apps/$app" params={{ org, app: item.slug }} className={cn(row, "ml-4", pathname.includes(`/apps/${item.slug}`) && "bg-panel text-text")}><Box className="size-3.5 shrink-0" /><span className="truncate">{item.name ?? item.slug}</span></Link>)}
      </div>)}
      {projects.isError ? <p className="px-2 text-xs text-muted">{t("sidebar.projectsFailed")}</p> : null}
    </nav>
  );
}

// PageBody centres page content with the standard gutters. `wide` removes the max width for
// editor-like pages; `flush` removes the padding too.
export function PageBody({
  children,
  wide = false,
  flush = false,
  className,
}: {
  children: ReactNode;
  wide?: boolean;
  flush?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex w-full min-w-0 flex-1 flex-col",
        !flush && "px-4 py-5 md:px-8 md:py-7",
        !wide && "mx-auto max-w-[1200px]",
        className,
      )}
    >
      {children}
    </div>
  );
}
