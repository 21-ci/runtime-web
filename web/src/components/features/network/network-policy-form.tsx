import { useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api";
import { TcpPortsField } from "./tcp-ports-field";

export function NetworkPolicyForm({ id, configured, effective, canEdit, pending, onSave }: {
  id: string;
  configured: number[] | null;
  effective?: number[] | null;
  canEdit: boolean;
  pending: boolean;
  onSave: (ports: number[] | null) => Promise<unknown>;
}) {
  const { t } = useTranslation("network");
  const [inherit, setInherit] = useState(configured === null);
  const [ports, setPorts] = useState((configured ?? []).map(String));
  const [error, setError] = useState("");
  const changed = inherit !== (configured === null) || (!inherit && JSON.stringify(ports.map(Number)) !== JSON.stringify(configured));
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    try {
      await onSave(inherit ? null : ports.map(Number));
      toast.success(t("saved"));
    } catch (err) {
      const fields = err instanceof ApiError ? Object.values(err.fieldErrors()) : [];
      setError(fields.length ? fields.join("; ") : err instanceof Error ? err.message : t("saveFailed"));
    }
  }
  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-4" aria-label={t("title")}>
      {!canEdit ? <p className="text-[13px] text-muted">{t("orgAdminOnly")}</p> : null}
      <div className="flex items-center gap-2">
        <input type="checkbox" id={`${id}-inherit`} checked={inherit} onChange={(e) => setInherit(e.target.checked)} disabled={!canEdit || pending} className="size-4 accent-accent" />
        <Label htmlFor={`${id}-inherit`}>{t("inherit")}</Label>
      </div>
      <TcpPortsField id={`${id}-ports`} value={ports} onChange={setPorts} disabled={inherit || !canEdit || pending} />
      <p className="text-[13px] text-muted">{inherit ? t("inheriting") : ports.length ? t("restricted") : t("denyAll")}</p>
      {effective !== undefined ? <p className="text-[13px] text-muted">{t("effective")}: {effective === null ? t("unavailable") : effective.length ? effective.join(", ") : t("none")}</p> : null}
      {error ? <p role="alert" className="text-[13px] text-danger-text">{error}</p> : null}
      {canEdit ? <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="default" disabled={pending || !changed}>{pending ? t("saving") : t("save")}</Button>
        {changed ? <span className="text-[13px] text-muted">{t("unsaved")}</span> : null}
      </div> : null}
    </form>
  );
}
