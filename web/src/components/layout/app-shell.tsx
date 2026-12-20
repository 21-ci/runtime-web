import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMatches } from "@tanstack/react-router";
import { Menu, PanelLeft } from "lucide-react";
import { useTranslation } from "react-i18next";

import { AgentButton } from "@/components/features/agent/agent-panel";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { useOrgs } from "@/hooks/orgs";
import { applyTheme, readTheme, subscribeSystemTheme, writeTheme, type Theme } from "@/lib/theme";
import { cn } from "@/lib/utils";

import { Breadcrumbs } from "./breadcrumbs";
import { CommandMenu } from "./command-menu";
import { OnboardingGateSlot } from "./preferences-slot";
import { Sidebar } from "./sidebar";
import { ShellContext, readSidebarExpanded, writeSidebarExpanded, type ShellState } from "./shell-context";

// Routes opt out of the centred page column (editor-like pages) with staticData.fullBleed.
declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    fullBleed?: boolean;
  }
}

// The signed-in frame: a floating sidebar (full, or folded to an icon rail) beside a card holding
// the top bar and the page. Phones get the same sidebar in a sheet.
export function AppShell({ org, children }: { org: string | null; children: ReactNode }) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const [sidebarExpanded, setSidebarState] = useState(readSidebarExpanded);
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

  const setSidebarExpanded = useCallback((next: boolean) => {
    writeSidebarExpanded(next);
    setSidebarState(next);
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (e.key === "\\") {
        // ⌘\ folds the sidebar to its rail and back.
        e.preventDefault();
        setSidebarExpanded(!sidebarExpanded);
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sidebarExpanded, setSidebarExpanded]);

  const shell = useMemo<ShellState>(
    () => ({ paletteOpen, setPaletteOpen, theme, setTheme, sidebarExpanded, setSidebarExpanded }),
    [paletteOpen, theme, setTheme, sidebarExpanded, setSidebarExpanded],
  );

  return (
    <ShellContext.Provider value={shell}>
      <OnboardingGateSlot>
      <div className="flex min-h-dvh bg-bg text-text">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-surface-2 focus:px-3 focus:py-2 focus:shadow-menu"
        >
          {t("top.skipToContent")}
        </a>
        {/* The sidebar floats in its own rounded card beside the page; the rail is the same card at icon width. */}
        <aside
          aria-label={t("sidebar.label")}
          data-state={sidebarExpanded ? "expanded" : "collapsed"}
          className={cn(
            "sticky top-0 hidden h-dvh shrink-0 p-2 pr-0 transition-[width] duration-200 ease-ui md:flex",
            sidebarExpanded ? "w-64" : "w-[72px]",
          )}
        >
          <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-line bg-panel shadow-card">
            <Sidebar org={org} rail={!sidebarExpanded} />
          </div>
        </aside>
        <Sheet open={navigationOpen} onOpenChange={setNavigationOpen}>
          <SheetContent
            side="left"
            className="w-72 gap-0 bg-panel p-0"
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              // The sheet has no Radix trigger: hand focus back to the header button that opened it.
              event.preventDefault();
              menuButton.current?.focus();
            }}
          >
            <SheetTitle className="sr-only">{t("top.navigation")}</SheetTitle>
            <Sidebar org={org} rail={false} onNavigate={() => setNavigationOpen(false)} />
          </SheetContent>
        </Sheet>
        <div className="flex min-w-0 flex-1 flex-col md:my-2 md:mr-2 md:min-h-[calc(100dvh-1rem)] md:overflow-clip md:rounded-xl md:border md:border-line md:bg-surface">
        <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-1 border-b border-line bg-surface px-2 md:top-2 md:gap-2 md:rounded-t-xl md:px-4">
          <Button ref={menuButton} variant="ghost" size="icon" className="md:hidden" aria-label={t("top.openNavigation")} onClick={() => setNavigationOpen(true)}>
            <Menu aria-hidden="true" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="hidden md:inline-flex"
            aria-label={sidebarExpanded ? t("sidebar.collapse") : t("top.expandSidebar")}
            title={sidebarExpanded ? t("sidebar.collapseTitle") : t("top.expandSidebarTitle")}
            aria-expanded={sidebarExpanded}
            onClick={() => setSidebarExpanded(!sidebarExpanded)}
          >
            <PanelLeft aria-hidden="true" />
          </Button>
          <Separator orientation="vertical" className="mx-1 hidden !h-4 md:flex" />
          <Breadcrumbs org={org} />
          <div className="ms-auto flex items-center gap-2">{org && role ? <AgentButton org={org} role={role} /> : null}</div>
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
