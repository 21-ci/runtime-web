import { useTranslation } from "react-i18next";

import { Segmented } from "@/components/ui/segmented";
import { LANGUAGES, currentLanguage, setLanguage } from "@/lib/i18n";
import { usePreferences, type Density, type Mode } from "@/lib/preferences";
import type { Theme } from "@/lib/theme";
import { cn } from "@/lib/utils";

function Field({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-sm font-medium text-text">{label}</div>
      {children}
      <p className="text-[13px] text-muted">{hint}</p>
    </div>
  );
}

// PreferenceFields is the shared control set for the welcome and the Preferences panel. Every
// change applies at once and can be reverted by choosing the other value.
export function PreferenceFields() {
  const { t } = useTranslation("preferences");
  const { prefs, update } = usePreferences();
  const lang = currentLanguage();

  return (
    <div className="flex flex-col gap-4">
      <Field label={t("density.label")} hint={t("density.hint")}>
        <Segmented<Density>
          label={t("density.label")}
          value={prefs.density}
          onChange={(density) => update({ density })}
          options={[
            { value: "comfortable", label: t("density.comfortable") },
            { value: "compact", label: t("density.compact") },
          ]}
        />
      </Field>
      <Field label={t("theme.label")} hint={t("theme.hint")}>
        <Segmented<Theme>
          label={t("theme.label")}
          value={prefs.theme}
          onChange={(theme) => update({ theme })}
          options={[
            { value: "system", label: t("theme.system") },
            { value: "light", label: t("theme.light") },
            { value: "dark", label: t("theme.dark") },
          ]}
        />
      </Field>
      <Field label={t("mode.label")} hint={t(`mode.hint_${prefs.mode}`)}>
        <Segmented<Mode>
          label={t("mode.label")}
          value={prefs.mode}
          onChange={(mode) => update({ mode })}
          options={[
            { value: "guided", label: t("mode.guided") },
            { value: "advanced", label: t("mode.advanced") },
          ]}
        />
      </Field>
      <Field label={t("language.label")} hint={t("language.hint")}>
        <Segmented
          label={t("language.label")}
          value={lang}
          onChange={(code) => void setLanguage(code)}
          options={LANGUAGES.map((l) => ({ value: l.code, label: l.label }))}
        />
      </Field>
      <Preview density={prefs.density} theme={prefs.theme} />
    </div>
  );
}

function Preview({ density, theme }: { density: Density; theme: Theme }) {
  const { t } = useTranslation("preferences");
  const dark =
    theme === "dark" || (theme === "system" && typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  return (
    <div
      data-testid="preferences-preview"
      data-density={density}
      aria-label={t("preview.label")}
      role="group"
      className={cn(
        "rounded-md border border-line-strong px-3 text-sm",
        dark ? "bg-neutral-900 text-neutral-100" : "bg-white text-neutral-900",
        density === "compact" ? "py-1.5" : "py-3",
      )}
    >
      <div className="font-medium break-words">{t("preview.title")}</div>
      <div className={cn("break-words opacity-80", density === "compact" ? "text-[13px]" : "text-sm")}>{t("preview.body")}</div>
    </div>
  );
}
