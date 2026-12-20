import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";

import { PREFERENCES_KEY_PREFIX, parsePreferences } from "@/lib/preferences";
import { i18n } from "@/lib/i18n";

import { OnboardingGate, PreferencesPanel } from "./index";

function wrap(ui: ReactNode, userId?: string) {
  const qc = new QueryClient();
  if (userId) qc.setQueryData(["me"], { user: { id: userId } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

afterEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("data-density");
  document.documentElement.removeAttribute("data-mode");
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.classList.remove("dark");
});

describe("parsePreferences", () => {
  it("falls back field by field on unknown or foreign values", () => {
    const p = parsePreferences(JSON.stringify({ v: 1, density: "huge", theme: "dark", mode: 3 }));
    expect(p).toMatchObject({ density: "comfortable", theme: "dark", mode: "guided", onboarded: false });
    expect(parsePreferences("{oops")).toMatchObject({ theme: "system" });
    expect(parsePreferences(JSON.stringify({ v: 9, theme: "dark" })).theme).toBe("system");
  });
});

describe("PreferencesPanel", () => {
  it("applies choices to <html> and persists them per account", async () => {
    const user = userEvent.setup();
    wrap(<PreferencesPanel />, "u1");
    await user.click(screen.getByRole("radio", { name: "Compact" }));
    await user.click(screen.getByRole("radio", { name: "Dark" }));
    await user.click(screen.getByRole("radio", { name: "Advanced" }));
    const root = document.documentElement;
    expect(root).toHaveAttribute("data-density", "compact");
    expect(root).toHaveAttribute("data-theme", "dark");
    expect(root).toHaveAttribute("data-mode", "advanced");
    expect(JSON.parse(localStorage.getItem(PREFERENCES_KEY_PREFIX + "u1")!)).toMatchObject({ density: "compact", theme: "dark", mode: "advanced" });
  });

  it("does not leak one account's choices into another", async () => {
    const user = userEvent.setup();
    const first = wrap(<PreferencesPanel />, "u1");
    await user.click(screen.getByRole("radio", { name: "Compact" }));
    first.unmount();
    wrap(<PreferencesPanel />, "u2");
    expect(screen.getByRole("radio", { name: "Comfortable" })).toBeChecked();
    expect(document.documentElement).toHaveAttribute("data-density", "comfortable");
  });

  it("lists every registered language and switches it", async () => {
    const user = userEvent.setup();
    wrap(<PreferencesPanel />, "u1");
    expect(screen.getByRole("radio", { name: "Русский" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Oʻzbekcha" })).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Русский" }));
    expect(await screen.findByRole("heading", { name: "Настройки" })).toBeInTheDocument();
    await i18n.changeLanguage("en");
  });

  it("restores defaults", async () => {
    const user = userEvent.setup();
    wrap(<PreferencesPanel />, "u1");
    await user.click(screen.getByRole("radio", { name: "Compact" }));
    await user.click(screen.getByRole("button", { name: "Restore defaults" }));
    expect(screen.getByRole("radio", { name: "Comfortable" })).toBeChecked();
  });
});

describe("OnboardingGate", () => {
  it("shows the welcome once; skip dismisses it and keeps it dismissed", async () => {
    const user = userEvent.setup();
    const { unmount } = wrap(<OnboardingGate>app</OnboardingGate>, "u1");
    expect(screen.getByText("app")).toBeInTheDocument();
    await user.click(await screen.findByRole("button", { name: "Skip for now" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    unmount();
    wrap(<OnboardingGate>app</OnboardingGate>, "u1");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("stays hidden when signed out", () => {
    wrap(<OnboardingGate>app</OnboardingGate>);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
