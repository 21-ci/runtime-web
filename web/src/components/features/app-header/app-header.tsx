import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { ChevronDown, ExternalLink, Rocket } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";

import { APP_SECTIONS, APP_TOOLS } from "@/components/layout/nav-config";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { UrlBar } from "@/components/ui/url-bar";
import type { AppSummary } from "@/hooks/orgs";
import { cn } from "@/lib/utils";

import { useCanDeploy } from "@/components/features/editor/hooks";
import { AppIconPicker } from "./app-icon-picker";
import type { AppView } from "./hooks";

const STATE_VARIANT = { ready: "success", failed: "danger", building: "warning", pending: "warning" } as const;
type KnownState = keyof typeof STATE_VARIANT;
const isKnownState = (s: string): s is KnownState => s in STATE_VARIANT;

// AppHeader heads the app overview: tile, name (the page h1), state, access, live version and URL. It holds
// its height while the app loads, so the page below does not jump.
export function AppHeader({ org, slug, app, view }: { org: string; slug: string; app?: AppSummary | undefined; view?: AppView | undefined }) {
  const { t } = useTranslation("app-header");
  const state = app?.status.build_state;
  const canEdit = useCanDeploy(org, app?.project) === true;
  return (
    <div data-testid="app-header" className="mx-auto flex w-full max-w-[1200px] flex-col gap-3 border-b border-line px-4 pt-6 pb-4 md:flex-row md:items-start md:px-8">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <AppIconPicker org={org} slug={slug} canEdit={canEdit} />
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="truncate text-2xl font-semibold leading-8 tracking-[-0.4px]">{app?.name ?? slug}</h1>
          <div className="flex min-h-5 flex-wrap items-center gap-1.5">
            {!app ? (
              <Skeleton className="h-5 w-32" />
            ) : (
              <>
                <Badge variant={state && isKnownState(state) ? STATE_VARIANT[state] : "default"} dot title={app.status.last_error ?? undefined}>
                  {state && isKnownState(state) ? t(`state.${state}`) : state}
                </Badge>
                {view ? <Badge variant="blue">{t(`access.${view.access}`)}</Badge> : null}
                {app.live_version !== null ? (
                  <Link
                    to="/$org/apps/$app/deployments"
                    params={{ org, app: slug }}
                    title={t("openDeployments")}
                    className="rounded-md outline-none hover:underline focus-visible:ring-2 focus-visible:ring-focus"
                  >
                    <Badge variant="outline">{t("live", { version: app.live_version })}</Badge>
                  </Link>
                ) : (
                  <Badge variant="outline">{t("noLive")}</Badge>
                )}
              </>
            )}
          </div>
        </div>
      </div>
      {view ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2 md:shrink-0 md:justify-end">
          <UrlBar url={view.url} hideOpen className="w-full md:w-[280px]" />
          <a href={view.url} target="_blank" rel="noreferrer" className={buttonVariants({ variant: "secondary" })}>
            <ExternalLink aria-hidden="true" />
            {t("open")}
          </a>
          <Link to="/$org/apps/$app/code" params={{ org, app: slug }} className={buttonVariants({ variant: "secondary" })}>{t("edit")}</Link>
          <Link to="/$org/apps/$app/deployments" params={{ org, app: slug }} className={buttonVariants({ variant: "default" })}>
            <Rocket aria-hidden="true" />
            {t("deploy")}
          </Link>
        </div>
      ) : (
        <Skeleton className="h-10 w-full md:w-[380px] md:shrink-0" />
      )}
    </div>
  );
}

// useTabShortcuts: "g" then a section's key opens that tab. Never while typing or with a modifier held.
function useTabShortcuts(org: string, slug: string) {
  const navigate = useNavigate();
  useEffect(() => {
    let armedAt = 0;
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el?.closest?.("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
      const armed = Date.now() - armedAt < 1000;
      armedAt = 0;
      if (!armed) {
        if (e.key === "g") armedAt = Date.now();
        return;
      }
      const section = [...APP_SECTIONS, ...APP_TOOLS].find((s) => s.shortcut === e.key);
      if (section) void navigate({ to: section.to as "/$org/apps/$app", params: { org, app: slug } });
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [navigate, org, slug]);
}

const TAB =
  "-mb-px flex h-11 shrink-0 snap-start items-center gap-1 border-b-2 border-transparent px-2.5 text-sm text-muted outline-none transition-colors duration-[120ms] hover:text-text focus-visible:ring-2 focus-visible:ring-focus md:h-10";

// AppTabs is the app navigation at every width: Overview, Deployments, Logs and Settings, then the
// Tools menu (Code, Data, Analytics; "More" on phones). It sticks to the top while the page scrolls.
export function AppTabs({ org, slug }: { org: string; slug: string }) {
  const location = useLocation();
  const navigate = useNavigate();
  const navRef = useRef<HTMLElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  const { t } = useTranslation("shell");
  useTabShortcuts(org, slug);

  const base = `/${org}/apps/${slug}`;
  const rest = location.pathname.replace(/\/$/, "").slice(base.length);
  const activeTool = APP_TOOLS.find((s) => rest === s.to.slice("/$org/apps/$app".length));

  // Fade only the edges that have tabs hidden beyond them.
  function measure() {
    const nav = navRef.current;
    if (!nav) return;
    const start = nav.scrollLeft > 1;
    const end = nav.scrollLeft + nav.clientWidth < nav.scrollWidth - 1;
    setEdges((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }

  useEffect(() => {
    window.addEventListener("resize", measure);
    measure();
    return () => window.removeEventListener("resize", measure);
  }, []);

  // Keep the active tab visible when the strip scrolls (phones).
  useEffect(() => {
    const nav = navRef.current;
    const el = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !el) return;
    nav.scrollTo({ left: Math.max(0, el.offsetLeft - 16 - nav.offsetLeft), behavior: "auto" });
  }, [location.pathname]);

  const fade = edges.start || edges.end ? fadeMask(edges) : undefined;

  return (
    <div className="sticky top-14 z-10 border-b border-line bg-surface md:hidden">
      <nav
        ref={navRef}
        aria-label={t("nav.appSections")}
        onScroll={measure}
        style={fade}
        className="mx-auto flex max-w-[1200px] snap-x scroll-px-4 gap-0.5 overflow-x-auto px-4 pr-10 [scrollbar-width:none] md:px-6"
      >
        {APP_SECTIONS.map((s) => {
          const current = s.also?.some((p) => rest === p || rest.startsWith(`${p}/`)) ?? false;
          return (
            <Link
              key={s.to}
              to={s.to}
              params={{ org, app: slug }}
              title={`g ${s.shortcut}`}
              activeOptions={{ exact: s.exact ?? false, includeSearch: false }}
              aria-current={current ? "page" : undefined}
              className={cn(TAB, current && "border-text text-text")}
              activeProps={{ className: "border-text text-text", "aria-current": "page" }}
            >
              {t(s.labelKey)}
            </Link>
          );
        })}
        <DropdownMenu>
          <DropdownMenuTrigger className={cn(TAB, "cursor-pointer", activeTool && "border-text text-text")}>
            {activeTool ? (
              t(activeTool.labelKey)
            ) : (
              <>
                <span className="sm:hidden">{t("appNav.more")}</span>
                <span className="hidden sm:inline">{t("appNav.tools")}</span>
              </>
            )}
            <ChevronDown aria-hidden="true" className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-[200px]">
            {APP_TOOLS.map((s) => (
              <DropdownMenuItem
                key={s.to}
                onSelect={() => void navigate({ to: s.to as "/$org/apps/$app", params: { org, app: slug } })}
                className="justify-between"
              >
                <span className="flex items-center gap-2">
                  <s.icon aria-hidden="true" />
                  {t(s.labelKey)}
                </span>
                <kbd className="font-mono text-[11px] text-muted">g {s.shortcut}</kbd>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </nav>
    </div>
  );
}

// fadeMask fades the tab bar edges that have more tabs beyond them (a CSS mask, so no overlay).
function fadeMask({ start, end }: { start: boolean; end: boolean }): CSSProperties {
  const left = start ? "transparent, #000 32px" : "#000, #000";
  const right = end ? "#000 calc(100% - 32px), transparent" : "#000, #000";
  const mask = `linear-gradient(to right, ${left}, ${right})`;
  return { maskImage: mask, WebkitMaskImage: mask };
}
