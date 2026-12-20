import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { usePreferences } from "@/lib/preferences";

import { PreferenceFields } from "./preference-fields";

// OnboardingGate renders its children and, on a signed-in account's first visit, a skippable
// welcome. Skipping, closing and finishing all mark it done; choices apply live and stay editable
// in the Preferences panel.
export function OnboardingGate({ children }: { children: ReactNode }) {
  const { t } = useTranslation("preferences");
  const { signedIn, prefs, completeOnboarding } = usePreferences();
  return (
    <>
      {children}
      <Dialog open={signedIn && !prefs.onboarded} onOpenChange={(open) => !open && completeOnboarding()}>
        <DialogContent className="max-h-[calc(100dvh-32px)] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t("welcome.title")}</DialogTitle>
            <DialogDescription>{t("welcome.description")}</DialogDescription>
          </DialogHeader>
          <PreferenceFields />
          <DialogFooter className="flex-wrap">
            <Button variant="ghost" onClick={completeOnboarding}>
              {t("welcome.skip")}
            </Button>
            <Button onClick={completeOnboarding}>{t("welcome.done")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
