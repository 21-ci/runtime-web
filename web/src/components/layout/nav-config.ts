import {
  Archive,
  BellRing,
  Building2,
  ChartNoAxesColumn,
  Code2,
  Database,
  Globe,
  History,
  LayoutDashboard,
  Plug,
  ScrollText,
  Server,
  Settings,
  Users,
  type LucideIcon,
  Network,
  Package,
} from "lucide-react";

// Navigation tables for the console shell. Labels are keys in the `shell` namespace.

// INSTANCE_SECTIONS are the instance-admin pages (the Instance area, instance admins only; the API
// authorizes every admin call regardless). Runtime connection comes first: it is the instance's root.
export const INSTANCE_SECTIONS = [
  { to: "/admin/runtime", labelKey: "instance.runtime", icon: Plug },
  { to: "/admin/users", labelKey: "instance.users", icon: Users },
  { to: "/admin/orgs", labelKey: "instance.organizations", icon: Building2 },
  { to: "/admin/node", labelKey: "instance.node", icon: Server },
  { to: "/admin/cluster", labelKey: "instance.cluster", icon: Network },
  { to: "/admin/domains", labelKey: "instance.domains", icon: Globe },
  { to: "/admin/backups", labelKey: "instance.backups", icon: Archive },
  { to: "/admin/cache", labelKey: "instance.cache", icon: Database },
  { to: "/admin/alerts", labelKey: "instance.alerts", icon: BellRing },
  { to: "/admin/audit", labelKey: "instance.auditLog", icon: ScrollText },
  { to: "/admin/settings", labelKey: "instance.settings", icon: Settings },
] as const satisfies readonly { to: string; labelKey: string; icon: LucideIcon }[];

type AppSectionKey = `appNav.${"overview" | "analytics" | "code" | "logs" | "deployments" | "data" | "settings" | "dependencies"}`;

export type AppSection = {
  to: string;
  labelKey: AppSectionKey;
  icon: LucideIcon;
  /** The key after "g" that opens the section. */
  shortcut: string;
  exact?: boolean;
  /** Paths (after /apps/$app) that also mark this tab current. */
  also?: readonly string[];
};

// APP_SECTIONS are the four primary app tabs. Settings owns env, domains, triggers and Git.
export const APP_SECTIONS: readonly AppSection[] = [
  { to: "/$org/apps/$app", labelKey: "appNav.overview", icon: LayoutDashboard, shortcut: "o", exact: true },
  { to: "/$org/apps/$app/deployments", labelKey: "appNav.deployments", icon: History, shortcut: "d" },
  { to: "/$org/apps/$app/logs", labelKey: "appNav.logs", icon: ScrollText, shortcut: "l" },
  {
    to: "/$org/apps/$app/settings",
    labelKey: "appNav.settings",
    icon: Settings,
    shortcut: "s",
    also: ["/env", "/domains", "/triggers", "/branches"],
  },
];

// APP_TOOLS sit behind the Tools menu (More on phones).
export const APP_TOOLS: readonly AppSection[] = [
  { to: "/$org/apps/$app/dependencies", labelKey: "appNav.dependencies", icon: Package, shortcut: "p" },
  { to: "/$org/apps/$app/data", labelKey: "appNav.data", icon: Database, shortcut: "x" },
  { to: "/$org/apps/$app/analytics", labelKey: "appNav.analytics", icon: ChartNoAxesColumn, shortcut: "a" },
  { to: "/$org/apps/$app/code", labelKey: "appNav.code", icon: Code2, shortcut: "c" },
];

export const APP_CODE: AppSection = { to: "/$org/apps/$app/code", labelKey: "appNav.code", icon: Code2, shortcut: "c" };

type OrgNavKey = `nav.${"projects" | "activity"}` | "nav.settings";
// ORG_SECTIONS are the three organization pages; Members, Tokens and Usage live under Settings.
export const ORG_SECTIONS = [
  { to: "/$org", labelKey: "nav.projects", match: "projects" },
  { to: "/$org/settings/audit", labelKey: "nav.activity", match: "activity" },
  { to: "/$org/settings/general", labelKey: "nav.settings", match: "settings" },
] as const satisfies readonly { to: string; labelKey: OrgNavKey; match: string }[];

// ORG_SETTINGS are the deep links shown beside organization Settings.
export const ORG_SETTINGS = [
  { to: "/$org/settings/general", labelKey: "nav.general" },
  { to: "/$org/settings/members", labelKey: "nav.members" },
  { to: "/$org/settings/tokens", labelKey: "nav.tokens" },
  { to: "/$org/settings/mcp", labelKey: "nav.mcp" },
  { to: "/$org/settings/usage", labelKey: "orgNav.usage" },
  { to: "/$org/settings/alerts", labelKey: "nav.alerts" },
  { to: "/$org/settings/preferences", labelKey: "nav.preferences" },
] as const;

// orgSectionOf maps a pathname to the organization section that owns it.
export function orgSectionOf(pathname: string): "projects" | "activity" | "settings" {
  const p = pathname.replace(/\/$/, "");
  if (/^\/[^/]+\/settings\/audit$/.test(p)) return "activity";
  if (/^\/[^/]+\/settings(\/|$)/.test(p)) return "settings";
  return "projects";
}

export function buildDot(state: string): string {
  if (state === "ready") return "bg-tag-green-solid";
  if (state === "failed") return "bg-tag-red-solid";
  if (state === "building" || state === "pending") return "bg-tag-yellow-solid";
  return "bg-tag-gray-solid";
}
