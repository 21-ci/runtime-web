import type { ReactNode } from "react";

import { OnboardingGate, PreferencesPanel } from "@/components/features/preferences";

// The shell mounts the preferences panel (a settings route) and the onboarding gate (around the
// shell frame) without owning either one.
export function PreferencesPanelSlot() {
  return <PreferencesPanel />;
}

export function OnboardingGateSlot({ children }: { children: ReactNode }) {
  return <OnboardingGate>{children}</OnboardingGate>;
}
