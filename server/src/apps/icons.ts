// A per-app icon the console shows next to the app's name. Kept in console KV (one map per org), so it needs
// no schema and no runtime field; apps without an entry use the default.

import type { Deps } from "../app.ts";
import { invalid } from "../http/errors.ts";

export const APP_ICONS = [
  "box", "globe", "zap", "rocket", "database", "cloud", "cpu", "code", "terminal", "bot", "bell", "mail",
  "shopping-cart", "credit-card", "image", "music", "chart", "shield", "key", "link", "clock", "users", "heart", "star",
] as const;
export const APP_HUES = ["gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red", "teal"] as const;

export interface AppIcon {
  icon: (typeof APP_ICONS)[number];
  hue: (typeof APP_HUES)[number];
}

const key = (orgId: string) => `app-icons:${orgId}`;

export async function readIcons(deps: Deps, orgId: string): Promise<Record<string, AppIcon>> {
  return (await deps.storage.kv.get<Record<string, AppIcon>>(key(orgId))) ?? {};
}

export function parseIcon(b: Record<string, unknown>): AppIcon {
  const fields: Record<string, string> = {};
  if (!(APP_ICONS as readonly unknown[]).includes(b.icon)) fields.icon = "not_one_of";
  if (!(APP_HUES as readonly unknown[]).includes(b.hue)) fields.hue = "not_one_of";
  if (Object.keys(fields).length) throw invalid(fields);
  return { icon: b.icon as AppIcon["icon"], hue: b.hue as AppIcon["hue"] };
}

export async function writeIcon(deps: Deps, orgId: string, slug: string, icon: AppIcon | null): Promise<void> {
  const all = await readIcons(deps, orgId);
  const next = Object.fromEntries(Object.entries(all).filter(([k]) => k !== slug));
  if (icon) next[slug] = icon;
  await deps.storage.kv.set(key(orgId), next);
}
