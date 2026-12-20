import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

import type { Me } from "@/routes/__root";
import { applyTheme, subscribeSystemTheme, writeTheme, type Theme } from "@/lib/theme";

// Per-device display preferences, stored as one versioned record per signed-in account so a shared
// browser never carries one account's choices into another. Language stays in the i18n registry's
// own key (see lib/i18n). Nothing here changes permissions or approval policy.
export type Density = "comfortable" | "compact";
export type Mode = "guided" | "advanced";

export type Preferences = {
  density: Density;
  theme: Theme;
  mode: Mode;
  /** True once the welcome was completed or skipped. */
  onboarded: boolean;
};

export const PREFERENCES_VERSION = 1;
export const PREFERENCES_KEY_PREFIX = "rtweb.prefs.v1:";
export const DEVICE_SCOPE = "device";

export const DEFAULT_PREFERENCES: Preferences = {
  density: "comfortable",
  theme: "system",
  mode: "guided",
  onboarded: false,
};

export const DENSITIES: readonly Density[] = ["comfortable", "compact"];
export const THEMES: readonly Theme[] = ["system", "light", "dark"];
export const MODES: readonly Mode[] = ["guided", "advanced"];

function oneOf<T extends string>(allowed: readonly T[], value: unknown, fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

// parsePreferences accepts anything: a corrupt, foreign-version or partial record falls back field by field.
export function parsePreferences(raw: string | null): Preferences {
  if (!raw) return DEFAULT_PREFERENCES;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return DEFAULT_PREFERENCES;
  }
  if (typeof v !== "object" || v === null || (v as { v?: unknown }).v !== PREFERENCES_VERSION) return DEFAULT_PREFERENCES;
  const r = v as Record<string, unknown>;
  return {
    density: oneOf(DENSITIES, r.density, DEFAULT_PREFERENCES.density),
    theme: oneOf(THEMES, r.theme, DEFAULT_PREFERENCES.theme),
    mode: oneOf(MODES, r.mode, DEFAULT_PREFERENCES.mode),
    onboarded: r.onboarded === true,
  };
}

const storageKey = (scope: string) => PREFERENCES_KEY_PREFIX + scope;

function readRaw(scope: string): string | null {
  try {
    return localStorage.getItem(storageKey(scope));
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();
// Blocked storage keeps the choice for this page view only.
const memory = new Map<string, string>();

function writeRaw(scope: string, prefs: Preferences) {
  const raw = JSON.stringify({ v: PREFERENCES_VERSION, ...prefs });
  try {
    localStorage.setItem(storageKey(scope), raw);
    memory.delete(scope);
  } catch {
    // Storage blocked: kept in memory.
    memory.set(scope, raw);
  }
  listeners.forEach((l) => l());
}

function snapshot(scope: string): string | null {
  return readRaw(scope) ?? memory.get(scope) ?? null;
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

// applyPreferences projects the record onto <html>: data-density, data-theme (resolved light/dark),
// data-mode, plus the existing .dark class and rt-theme key the pre-paint script reads.
export function applyPreferences(prefs: Preferences) {
  const root = document.documentElement;
  root.setAttribute("data-density", prefs.density);
  root.setAttribute("data-mode", prefs.mode);
  writeTheme(prefs.theme);
  applyTheme(prefs.theme);
  root.setAttribute("data-theme", root.classList.contains("dark") ? "dark" : "light");
}

export type PreferencesApi = {
  scope: string;
  /** True when a signed-in account is known; the welcome only shows then. */
  signedIn: boolean;
  prefs: Preferences;
  update: (patch: Partial<Omit<Preferences, "onboarded">>) => void;
  /** Marks the welcome done (completed or skipped) without touching the other choices. */
  completeOnboarding: () => void;
  reset: () => void;
};

// usePreferences reads the record for the signed-in account (from the shared ["me"] cache, never
// fetching it), applies it to <html>, and follows OS theme changes while the choice is "system".
export function usePreferences(): PreferencesApi {
  const me = useQuery<Me | null>({ queryKey: ["me"], enabled: false, queryFn: () => null });
  const userId = me.data?.user?.id;
  const signedIn = typeof userId === "string" && userId !== "";
  const scope = signedIn ? userId : DEVICE_SCOPE;

  const raw = useSyncExternalStore(
    subscribe,
    () => snapshot(scope),
    () => null,
  );
  const prefs = useMemo(() => parsePreferences(raw), [raw]);

  useEffect(() => {
    applyPreferences(prefs);
    if (prefs.theme !== "system") return;
    return subscribeSystemTheme(() => applyPreferences(prefs));
  }, [prefs]);

  const update = useCallback(
    (patch: Partial<Omit<Preferences, "onboarded">>) => {
      writeRaw(scope, { ...parsePreferences(snapshot(scope)), ...patch });
    },
    [scope],
  );
  const completeOnboarding = useCallback(() => {
    writeRaw(scope, { ...parsePreferences(snapshot(scope)), onboarded: true });
  }, [scope]);
  const reset = useCallback(() => {
    writeRaw(scope, { ...DEFAULT_PREFERENCES, onboarded: true });
  }, [scope]);

  return { scope, signedIn, prefs, update, completeOnboarding, reset };
}
