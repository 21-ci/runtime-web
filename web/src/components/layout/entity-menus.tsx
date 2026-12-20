import { useNavigate } from "@tanstack/react-router";
import { Copy, History, Link2, Plus, ScrollText, Settings, SquareArrowOutUpRight, SquareCode } from "lucide-react";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import type { ContextMenuEntry } from "@/components/ui/context-menu";

// Right-click menus shared by every place the same thing is listed, so an app offers the same
// actions in the sidebar, a table, a card and the project page.

/** copyText puts text on the clipboard and says so. */
export function useCopy() {
  const { t } = useTranslation("common");
  return useCallback(
    (text: string) => {
      void navigator.clipboard?.writeText(text).then(() => toast.success(t("ctx.copied")));
    },
    [t],
  );
}

/** The actions of one app (service): its pages, its address and its name. */
export function useAppMenu(org: string): (app: { slug: string; name?: string | null }) => ContextMenuEntry[] {
  const { t } = useTranslation("common");
  const navigate = useNavigate();
  const copy = useCopy();
  return (app) => {
    const go = (to: "/$org/apps/$app" | "/$org/apps/$app/code" | "/$org/apps/$app/deployments" | "/$org/apps/$app/logs" | "/$org/apps/$app/settings") => () =>
      void navigate({ to, params: { org, app: app.slug } });
    const icon = (Icon: typeof Copy) => <Icon aria-hidden="true" />;
    return [
      { heading: app.name ?? app.slug },
      { label: t("ctx.open"), icon: icon(SquareArrowOutUpRight), onSelect: go("/$org/apps/$app") },
      { label: t("ctx.code"), icon: icon(SquareCode), onSelect: go("/$org/apps/$app/code") },
      { label: t("ctx.deployments"), icon: icon(History), onSelect: go("/$org/apps/$app/deployments") },
      { label: t("ctx.logs"), icon: icon(ScrollText), onSelect: go("/$org/apps/$app/logs") },
      { label: t("ctx.settings"), icon: icon(Settings), onSelect: go("/$org/apps/$app/settings") },
      { separator: true },
      { label: t("ctx.copyLink"), icon: icon(Link2), onSelect: () => copy(`${window.location.origin}/${org}/apps/${app.slug}`) },
      { label: t("ctx.copyName"), icon: icon(Copy), onSelect: () => copy(app.slug) },
    ];
  };
}

/** The actions of one project. `canCreateApp` is the same gate the sidebar's plus button uses. */
export function useProjectMenu(org: string): (project: { slug: string; name: string }, canCreateApp?: boolean) => ContextMenuEntry[] {
  const { t } = useTranslation("common");
  const navigate = useNavigate();
  const copy = useCopy();
  return (project, canCreateApp = false) => [
    { heading: project.name },
    {
      label: t("ctx.open"),
      icon: <SquareArrowOutUpRight aria-hidden="true" />,
      onSelect: () => void navigate({ to: "/$org/projects/$p", params: { org, p: project.slug } }),
    },
    ...(canCreateApp
      ? [
          {
            label: t("ctx.newApp"),
            icon: <Plus aria-hidden="true" />,
            onSelect: () => void navigate({ to: "/$org/apps/new", params: { org }, search: { project: project.slug } }),
          },
        ]
      : []),
    { separator: true },
    { label: t("ctx.copyLink"), icon: <Link2 aria-hidden="true" />, onSelect: () => copy(`${window.location.origin}/${org}/projects/${project.slug}`) },
    { label: t("ctx.copyName"), icon: <Copy aria-hidden="true" />, onSelect: () => copy(project.slug) },
  ];
}
