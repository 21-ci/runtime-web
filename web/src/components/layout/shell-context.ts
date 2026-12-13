import { createContext, useContext } from "react";

import type { Theme } from "@/lib/theme";

// ShellState is the app shell's shared UI state: the command palette, the theme choice and the
// sidebar's width. AppShell owns it; the sidebar, the top bar, the palette and the menus read it.
export type ShellState = {
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  /** True when the sidebar shows labels; false is the icon rail. Phones always use the sheet. */
  sidebarExpanded: boolean;
  setSidebarExpanded: (expanded: boolean) => void;
};

export const ShellContext = createContext<ShellState | null>(null);

// useShell returns the shell state. It throws outside AppShell, which is a programming error.
export function useShell(): ShellState {
  const s = useContext(ShellContext);
  if (!s) throw new Error("useShell must be used inside AppShell");
  return s;
}

// SHORTCUT_LABEL names the palette key for the platform: ⌘K on Apple devices, Ctrl K elsewhere.
export const SHORTCUT_LABEL =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform) ? "⌘K" : "Ctrl K";

const SIDEBAR_KEY = "rtweb.sidebar";

// The sidebar's width is a device preference: it is read before the first paint and kept out of
// the per-user preferences, which follow the user between devices.
export function readSidebarExpanded(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_KEY) !== "0";
  } catch {
    return true;
  }
}

export function writeSidebarExpanded(expanded: boolean) {
  try {
    localStorage.setItem(SIDEBAR_KEY, expanded ? "1" : "0");
  } catch {
    // Storage blocked: the sidebar stays as it is for this visit.
  }
}

// A list the user can fold (a project, the settings sections) remembers its state per device.
export function readStoredOpen(key: string, fallback: boolean): boolean {
  try {
    const raw = localStorage.getItem(`ui.collapse.sidebar.${key}`);
    return raw === null ? fallback : raw !== "0";
  } catch {
    return fallback;
  }
}

export function writeStoredOpen(key: string, open: boolean) {
  try {
    localStorage.setItem(`ui.collapse.sidebar.${key}`, open ? "1" : "0");
  } catch {
    // Storage blocked: the list opens as it did on this visit.
  }
}
