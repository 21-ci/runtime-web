import { useTranslation } from "react-i18next";

import { ChipInput } from "@/components/ui/chip-input";
import { Label } from "@/components/ui/label";

export function TcpPortsField({ id, value, onChange, disabled = false, error }: {
  id: string;
  value: string[];
  onChange: (ports: string[]) => void;
  disabled?: boolean;
  error?: string;
}) {
  const { t } = useTranslation("network");
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>{t("ports")}</Label>
      <ChipInput id={id} value={value} onChange={onChange} disabled={disabled}
        placeholder={t("placeholder")} invalid={Boolean(error)} describedBy={`${id}-hint${error ? ` ${id}-error` : ""}`}
        validate={(port) => /^\d+$/.test(port) && Number(port) >= 1 && Number(port) <= 65535 ? null : t("invalid")} />
      <p id={`${id}-hint`} className="text-[13px] text-muted">{t("portsHint")}</p>
      {error ? <p id={`${id}-error`} role="alert" className="text-[13px] text-danger-text">{error}</p> : null}
    </div>
  );
}
