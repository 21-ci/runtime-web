import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { usePreferences } from "@/lib/preferences";

import { PreferenceFields } from "./preference-fields";

// PreferencesPanel is the persistent place to change display choices; they apply immediately.
export function PreferencesPanel() {
  const { t } = useTranslation("preferences");
  const { reset } = usePreferences();
  return (
    <section aria-labelledby="preferences-title" className="flex max-w-xl flex-col gap-4">
      <div>
        <h2 id="preferences-title" className="text-base font-semibold">
          {t("title")}
        </h2>
        <p className="text-[13px] text-muted">{t("description")}</p>
      </div>
      <PreferenceFields />
      <div>
        <Button variant="secondary" onClick={reset}>
          {t("reset")}
        </Button>
      </div>
    </section>
  );
}
