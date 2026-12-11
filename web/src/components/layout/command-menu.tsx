import { useState } from "react";
import { Command } from "cmdk";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useRouter } from "@tanstack/react-router";
import {
  Boxes,
  FolderOpen,
  FolderPlus,
  LayoutDashboard,
  KeyRound,
  Plus,
  Settings,
  Shield,
  ShieldCheck,
  SunMoon,
  Users,
} from "lucide-react";

import { useIsInstanceAdmin } from "@/components/features/admin/gate";
import { CreateProjectDialog } from "@/components/features/org/create-project-dialog";
import { useApps, useOrgs, useProjects } from "@/hooks/orgs";
import { useCreateAppGate } from "./create-app-gate";
import { visibleSettings } from "./settings-registry";
import { useShell } from "./shell-context";
import { APP_SECTIONS, APP_TOOLS, buildDot } from "./nav-config";
import { cn } from "@/lib/utils";

const ITEM =
  "flex h-9 cursor-pointer items-center gap-2.5 rounded-md px-2 text-sm text-text transition-colors duration-[100ms] data-[selected=true]:bg-hover";
const HEADING =
  "[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[11px] [&_[cmdk-group-heading]]:font-semibold [&_[cmdk-group-heading]]:text-muted";
const ICON = "size-4 shrink-0 text-muted";

// settingsIcon picks the icon for a registry entry by its section.
function settingsIcon(path: string) {
  if (path.startsWith("/admin")) return Shield;
  if (path.startsWith("/me")) return ShieldCheck;
  return Settings;
}

// CommandMenu is the ⌘K / Ctrl+K palette: actions, navigation, settings, projects and apps.
// AppShell owns the open state and the shortcut; the items are scoped to the current org.
export function CommandMenu({ org }: { org: string }) {
  const { paletteOpen, setPaletteOpen, theme, setTheme } = useShell();
  const [createOpen, setCreateOpen] = useState(false);
  const navigate = useNavigate();
  const router = useRouter();
  const orgs = useOrgs();
  const projects = useProjects(org);
  const apps = useApps(org);
  const gate = useCreateAppGate(org);
  const { t } = useTranslation("shell");
  const params = useParams({ strict: false }) as { app?: string };
  const app = params.app && params.app !== "new" ? params.app : undefined;

  const role = orgs.data?.find((o) => o.slug === org)?.role;
  const canCreateProject = role === "owner" || role === "admin";
  const isAdmin = useIsInstanceAdmin();
  // Entries appear only for routes the router actually has; admin entries only for instance admins.
  const settings = visibleSettings(router.routesByPath, isAdmin);
  const projectName = (slug: string) => projects.data?.find((p) => p.slug === slug)?.name ?? slug;
  const isDark = theme === "dark" || (theme === "system" && document.documentElement.classList.contains("dark"));

  function run(action: () => void) {
    setPaletteOpen(false);
    action();
  }

  return (
    <>
      <Command.Dialog
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        label={t("palette.label")}
        overlayClassName="fixed inset-0 z-50 bg-overlay/35 dark:bg-overlay/55"
        contentClassName="fixed left-1/2 top-[14vh] z-50 w-[min(560px,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-lg border border-line bg-surface-2 text-text shadow-menu outline-none data-[state=open]:animate-[pop-in_160ms_var(--motion-ease)]"
      >
        <Command.Input
          placeholder={t("palette.placeholder")}
          className="h-11 w-full border-b border-line bg-transparent px-4 text-sm outline-none placeholder:text-muted"
        />
        <Command.List className="max-h-[min(50vh,420px)] overflow-y-auto p-1.5">
          <Command.Empty className="px-3 py-6 text-center text-sm text-muted">{t("palette.empty")}</Command.Empty>

          <Command.Group heading={t("palette.actions")} className={HEADING}>
            {gate.any ? (
              <Command.Item
                value={`new app ${t("palette.newApp")}`}
                onSelect={() =>
                  run(
                    () =>
                      void navigate({
                        to: "/$org/apps/new",
                        params: { org },
                        search: {},
                      }),
                  )
                }
                className={ITEM}
              >
                <Plus className={`${ICON}`} aria-hidden="true" /> {t("palette.newApp")}
              </Command.Item>
            ) : null}
            {canCreateProject ? (
              <Command.Item value={`new project ${t("palette.newProject")}`} onSelect={() => run(() => setCreateOpen(true))} className={ITEM}>
                <FolderPlus className={`${ICON}`} aria-hidden="true" /> {t("palette.newProject")}
              </Command.Item>
            ) : null}
            <Command.Item
              value={`toggle theme dark light ${t("palette.toggleTheme")}`}
              onSelect={() => run(() => setTheme(isDark ? "light" : "dark"))}
              className={ITEM}
            >
              <SunMoon className={ICON} aria-hidden="true" /> {t("palette.toggleTheme")}
            </Command.Item>
          </Command.Group>

          <Command.Group heading={t("palette.goTo")} className={HEADING}>
            <Command.Item
              value={`go to overview home ${t("palette.goToOverview")}`}
              onSelect={() => run(() => void navigate({ to: "/$org", params: { org } }))}
              className={ITEM}
            >
              <LayoutDashboard className={`${ICON}`} aria-hidden="true" /> {t("palette.goToOverview")}
            </Command.Item>
            <Command.Item
              value={`members invite people ${t("palette.goToMembers")}`}
              onSelect={() => run(() => void navigate({ to: "/$org/settings/members", params: { org } }))}
              className={ITEM}
            >
              <Users className={ICON} aria-hidden="true" /> {t("palette.goToMembers")}
            </Command.Item>
            <Command.Item
              value={`tokens api keys ${t("palette.goToTokens")}`}
              onSelect={() => run(() => void navigate({ to: "/$org/settings/tokens", params: { org } }))}
              className={ITEM}
            >
              <KeyRound className={ICON} aria-hidden="true" /> {t("palette.goToTokens")}
            </Command.Item>
            {isAdmin ? (
              <Command.Item
                value={`instance admin ${t("palette.instanceAdmin")}`}
                onSelect={() => run(() => void navigate({ to: "/admin/runtime" }))}
                className={ITEM}
              >
                <Shield className={`${ICON}`} aria-hidden="true" /> {t("palette.instanceAdmin")}
              </Command.Item>
            ) : null}
          </Command.Group>

          {app ? (
            <Command.Group heading={app} className={HEADING}>
              {[...APP_SECTIONS, ...APP_TOOLS].map((s) => (
                <Command.Item
                  key={s.to}
                  value={`app section ${t(s.labelKey)}`}
                  onSelect={() => run(() => void navigate({ to: s.to as "/$org/apps/$app", params: { org, app } }))}
                  className={ITEM}
                >
                  <s.icon className={ICON} aria-hidden="true" /> {t(s.labelKey)}
                </Command.Item>
              ))}
            </Command.Group>
          ) : null}

          {settings.length > 0 ? (
            <Command.Group heading={t("palette.settings")} className={HEADING}>
              {settings.map((e) => {
                const Icon = settingsIcon(e.path);
                return (
                  <Command.Item
                    key={e.path}
                    value={`settings ${t(e.labelKey)}${e.admin ? " admin" : ""}`}
                    onSelect={() => run(() => void navigate({ href: e.path.replace("$org", org) }))}
                    className={ITEM}
                  >
                    <Icon className={ICON} aria-hidden="true" /> {t(e.labelKey)}
                  </Command.Item>
                );
              })}
            </Command.Group>
          ) : null}

          {(projects.data ?? []).length > 0 ? (
            <Command.Group heading={t("palette.projects")} className={HEADING}>
              {(projects.data ?? []).map((p) => (
                <Command.Item
                  key={p.slug}
                  value={`project ${p.name} ${p.slug}`}
                  onSelect={() =>
                    run(
                      () =>
                        void navigate({
                          to: "/$org/projects/$p",
                          params: { org, p: p.slug },
                        }),
                    )
                  }
                  className={ITEM}
                >
                  <FolderOpen className={`${ICON}`} aria-hidden="true" /> {p.name}
                </Command.Item>
              ))}
            </Command.Group>
          ) : null}

          {(apps.data ?? []).length > 0 ? (
            <Command.Group heading={t("palette.apps")} className={HEADING}>
              {(apps.data ?? []).map((a) => (
                <Command.Item
                  key={`${a.project}/${a.slug}`}
                  value={`app ${a.name ?? ""} ${a.slug} ${a.project}`}
                  onSelect={() =>
                    run(
                      () =>
                        void navigate({
                          to: "/$org/apps/$app",
                          params: { org, app: a.slug },
                        }),
                    )
                  }
                  className={ITEM}
                >
                  <Boxes className={ICON} aria-hidden="true" />
                  <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", buildDot(a.status.build_state))} />
                  <span className="truncate">{a.name ?? a.slug}</span>
                  <span className="ml-auto shrink-0 text-xs text-muted">{projectName(a.project)}</span>
                </Command.Item>
              ))}
            </Command.Group>
          ) : null}
        </Command.List>
        <div className="flex h-8 items-center gap-3 border-t border-line bg-panel px-3 text-[11px] text-muted">
          <span>{t("palette.hintNavigate")}</span>
          <span>{t("palette.hintSelect")}</span>
          <span>{t("palette.hintClose")}</span>
        </div>
      </Command.Dialog>

      {canCreateProject ? <CreateProjectDialog org={org} open={createOpen} onOpenChange={setCreateOpen} /> : null}
    </>
  );
}
