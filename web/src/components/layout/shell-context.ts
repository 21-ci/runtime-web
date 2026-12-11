import { createContext, useContext } from "react";

import type { Theme } from "@/lib/theme";

// ShellState is the app shell's shared UI state: the command palette and the theme choice. AppShell
// owns it; the top bar, the palette and the account menu read it.
export type ShellState = {
  paletteOpen: boolean;
  setPaletteOpen: (open: boolean) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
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
