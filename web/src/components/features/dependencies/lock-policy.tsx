import { useTranslation } from "react-i18next";

import type { LockLevel, VulnPolicy } from "@/lib/vulns-api";
import { NativeSelect, Switch } from "@/components/ui/input";

const LEVELS: LockLevel[] = ["low", "medium", "high"];

export function LockPolicy({ policy, busy, onChange }: { policy: VulnPolicy; busy: boolean; onChange: (p: VulnPolicy) => void }) {
  const { t } = useTranslation("dependencies");
  return (
    <section className="space-y-3 rounded-lg border bg-card p-4">
      <h2 className="text-sm font-semibold">{t("policy.title")}</h2>
      <p className="text-sm text-muted-foreground">{t("policy.hint")}</p>
      <div className="flex flex-wrap items-center gap-4">
        <label className="flex items-center gap-2 text-sm">
          <Switch
            checked={policy.lock_enabled}
            disabled={busy}
            onChange={(e) => onChange({ ...policy, lock_enabled: e.target.checked })}
          />
          {t("policy.enable")}
        </label>
        <label className="flex items-center gap-2 text-sm">
          {t("policy.level")}
          <NativeSelect
            size="sm"
            className="w-auto"
            value={policy.level}
            disabled={busy}
            onChange={(e) => onChange({ ...policy, level: e.target.value as LockLevel })}
          >
            {LEVELS.map((l) => (
              <option key={l} value={l}>{t(`severity.${l}`)}</option>
            ))}
          </NativeSelect>
        </label>
      </div>
    </section>
  );
}
