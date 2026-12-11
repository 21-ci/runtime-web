import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Link, useLocation, useMatches, useParams } from "@tanstack/react-router";
import { Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useBranding } from "@/components/features/branding/hooks";
import { defaultIcon } from "@/components/features/branding/brand";
import { Button } from "@/components/ui/button";
import { applyTheme, readTheme, subscribeSystemTheme, writeTheme, type Theme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { AgentButton } from "@/components/features/agent/agent-panel";
import { NoticesPopup } from "@/components/features/notices/notices-popup";
import { useOrgs } from "@/hooks/orgs";
import { AccountMenu } from "./account-menu";
import { Breadcrumbs } from "./breadcrumbs";
import { CommandMenu } from "./command-menu";
import { INSTANCE_SECTIONS } from "./nav-config";
import { SHORTCUT_LABEL, ShellContext, useShell, type ShellState } from "./shell-context";

// Routes opt out of the centred page column (editor-like pages) with staticData.fullBleed.
declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    fullBleed?: boolean;
  }
}

// AppShell is the signed-in frame, Vercel style: a top bar (brand, org / project / app path, search,
// account) and, below it, the tab strip of the current scope that sticks while the page scrolls. Org
// pages get the org tabs, instance-admin pages the Instance tabs; app pages render their own tabs. It
// owns the shell state (palette, theme). The skip link is the first focus stop. `org` is the org in
// scope (null when the user has none, or while an admin page loads the org list).
export function AppShell({ org, children }: { org: string | null; children: ReactNode }) {
  const [paletteOpen, setPaletteOpen] = useState(false);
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
      <div className="flex min-h-dvh flex-col bg-bg text-text">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-surface-2 focus:px-3 focus:py-2 focus:shadow-menu"
        >
          {t("top.skipToContent")}
        </a>

        <header className="flex h-14 shrink-0 items-center gap-1 border-b border-line bg-surface px-2 md:gap-2 md:px-6">
          <BrandMark />
          <Breadcrumbs org={org} />
          {org ? <SearchButton /> : null}
          {org && role ? <AgentButton org={org} role={role} /> : null}
          <NoticesPopup />
          <AccountMenu />
        </header>
        <ScopeTabs org={org} />

        <main id="main" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">
          {fullBleed ? children : <PageBody>{children}</PageBody>}
        </main>

        {org ? <CommandMenu org={org} /> : null}
      </div>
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
    <>
      <button
        type="button"
        onClick={() => setPaletteOpen(true)}
        className="hidden h-8 w-60 cursor-pointer items-center gap-2 rounded-md border border-line bg-panel px-2.5 text-sm text-muted outline-none transition-colors duration-[120ms] hover:border-line-strong hover:text-text focus-visible:ring-2 focus-visible:ring-focus md:flex"
      >
        <Search aria-hidden="true" className="size-4" />
        <span className="flex-1 text-left">{t("top.search")}</span>
        <kbd className="rounded border border-line bg-panel-2 px-1 font-mono text-[11px]">{SHORTCUT_LABEL}</kbd>
      </button>
      <Button variant="ghost" size="icon" aria-label={t("top.search")} onClick={() => setPaletteOpen(true)} className="md:hidden">
        <Search aria-hidden="true" />
      </Button>
    </>
  );
}

const TAB =
  "-mb-px flex h-11 shrink-0 items-center border-b-2 border-transparent px-2.5 text-sm text-muted outline-none transition-colors duration-[120ms] hover:text-text focus-visible:ring-2 focus-visible:ring-focus md:h-10";
const TAB_ON = "border-text text-text";

type ScopeTab = { key: string; label: string; to: string; params?: Record<string, string>; current: boolean };

// ScopeTabs is the tab strip of the org or the Instance area. App pages draw their own (AppTabs).
function ScopeTabs({ org }: { org: string | null }) {
  const { pathname } = useLocation();
  const params = useParams({ strict: false }) as { app?: string };
  const { t } = useTranslation("shell");
  const here = pathname.replace(/\/$/, "");

  if (params.app && params.app !== "new") return null;

  let label: string;
  let tabs: ScopeTab[];
  if (here === "/admin" || here.startsWith("/admin/")) {
    label = t("instance.title");
    tabs = INSTANCE_SECTIONS.map((s) => ({ key: s.to, label: t(s.labelKey), to: s.to, current: here.startsWith(s.to) }));
  } else if (org) {
    const base = `/${org}`;
    const rest = here.slice(base.length);
    label = t("nav.organization");
    tabs = [
      {
        key: "projects",
        label: t("nav.projects"),
        to: "/$org",
        params: { org },
        current: rest === "" || rest.startsWith("/projects") || rest.startsWith("/apps"),
      },
      { key: "members", label: t("nav.members"), to: "/$org/settings/members", params: { org }, current: rest === "/settings/members" },
      { key: "tokens", label: t("nav.tokens"), to: "/$org/settings/tokens", params: { org }, current: rest === "/settings/tokens" },
      { key: "usage", label: t("orgNav.usage"), to: "/$org/settings/usage", params: { org }, current: rest === "/settings/usage" },
      {
        key: "settings",
        label: t("nav.settings"),
        to: "/$org/settings/general",
        params: { org },
        current: ["/settings/general", "/settings/alerts", "/settings/audit"].includes(rest),
      },
    ];
  } else {
    return null;
  }

  return (
    <div className="sticky top-0 z-10 border-b border-line bg-surface">
      <nav aria-label={label} className="flex gap-0.5 overflow-x-auto px-2 [scrollbar-width:none] md:px-4">
        {tabs.map((tab) => (
          <Link
            key={tab.key}
            to={tab.to}
            params={tab.params}
            aria-current={tab.current ? "page" : undefined}
            className={cn(TAB, tab.current && TAB_ON)}
          >
            {tab.label}
          </Link>
        ))}
      </nav>
    </div>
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
