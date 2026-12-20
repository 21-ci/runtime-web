import { createFileRoute } from "@tanstack/react-router";

import { PreferencesPanelSlot } from "@/components/layout/preferences-slot";

export const Route = createFileRoute("/$org/settings/preferences")({
  component: PreferencesPanelSlot,
});
