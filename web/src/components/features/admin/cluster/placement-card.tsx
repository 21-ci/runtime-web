import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/input";
import { SectionCard } from "@/components/ui/section-card";
import { errorMessage } from "@/lib/error-message";
import { MigrateDialog, MigrationProgress } from "./migrate-dialog";
import { useClusterAction, useClusterNodes, type NodeView } from "./use-cluster";
import { migrationApi, usePlacements, useMigrations, TERMINAL, type ServicePlacement } from "./use-migrations";

export function PlacementCard({ service }: { service: string }) {
  const placements = usePlacements();
  const nodes = useClusterNodes(true);
  const placement = placements.data?.items.find((p) => p.service === service);
  if (placements.isError) return <p role="alert" className="text-danger-text">{errorMessage(placements.error)}</p>;
  if (!placement) return null;
  return <PlacementDetails key={service} placement={placement} nodes={nodes.data ?? []} />;
}
function PlacementDetails({ placement, nodes }: { placement: ServicePlacement; nodes: NodeView[] }) {
  const { t } = useTranslation("cluster");
  const [open, setOpen] = useState(false);
  const history = useMigrations(placement.service);
  const save = useClusterAction((body: { standbys?: string[]; pinned?: boolean }) => migrationApi.placement(placement.service, body));
  const rollback = useClusterAction((mid: string) => migrationApi.action(placement.service, mid, "rollback"));
  return <SectionCard title={t("placement.title")} actions={<Button size="sm" disabled={placement.pinned} onClick={() => setOpen(true)}>{t("migration.start")}</Button>}>
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2"><span className="text-sm text-muted">{t("placement.primary")}</span><span className="break-all font-medium">{nodes.find((n) => n.id === placement.primary)?.name ?? placement.primary}</span><Badge variant="success">{t("placement.running")}</Badge></div>
      <label className="flex items-center gap-2 text-sm"><Switch checked={placement.pinned ?? false} disabled={save.isPending} onChange={(e) => save.mutate({ pinned: e.target.checked })} />{t("placement.pinned")}</label>
      <fieldset disabled={save.isPending} className="space-y-2"><legend className="mb-2 text-sm font-medium">{t("placement.standbys")}</legend>{nodes.filter((n) => n.id !== placement.primary && n.role !== "witness").map((n) => { const standby = placement.standbys.find((s) => s.node === n.id); return <label key={n.id} className="flex flex-wrap items-center gap-2 text-sm"><input type="checkbox" checked={!!standby} onChange={(e) => save.mutate({ standbys: e.target.checked ? [...placement.standbys.map((s) => s.node), n.id] : placement.standbys.filter((s) => s.node !== n.id).map((s) => s.node) })} /><span>{n.name}</span>{standby ? <Badge variant={standby.state === "warm" ? "blue" : "default"}>{t(`placement.${standby.state}`)}{standby.lag_ms != null ? ` · ${standby.lag_ms} ms` : ""}</Badge> : null}</label>; })}</fieldset>
      {save.error || rollback.error ? <p role="alert" className="text-sm text-danger-text">{errorMessage(save.error ?? rollback.error)}</p> : null}
      <h3 className="text-sm font-medium">{t("migration.history")}</h3>
      {history.isError ? <div role="alert" className="space-y-2"><p className="text-sm text-danger-text">{errorMessage(history.error)}</p><Button size="sm" variant="secondary" disabled={history.isFetching} onClick={() => void history.refetch()}>{t("migration.retry")}</Button></div> : <ul className="divide-y divide-line">{history.data?.items.map((m) => <li key={m.id} className="space-y-2 py-3"><div className="flex flex-wrap items-center justify-between gap-2 text-sm"><span className="break-all">{m.from} → {m.to}</span><Badge>{t(`migration.phases.${m.state}`, { defaultValue: m.state })}</Badge></div><time className="text-xs text-muted">{new Date(m.started_at).toLocaleString()}</time>{!TERMINAL[m.state] ? <MigrationProgress migration={m} /> : m.pause_ms != null ? <p className="text-xs text-muted">{t("migration.pause", { ms: m.pause_ms })}</p> : null}{m.error ? <p className="text-sm text-danger-text">{m.error}</p> : null}{m.state === "Committed" ? <Button size="sm" variant="secondary" disabled={rollback.isPending} onClick={() => rollback.mutate(m.id)}>{t("migration.rollback")}</Button> : null}</li>)}</ul>}
      {!history.isError && history.data?.items.length === 0 ? <p className="text-sm text-muted">{t("migration.empty")}</p> : null}
    </div><MigrateDialog key={open ? "open" : "closed"} placement={placement} nodes={nodes} open={open} onOpenChange={setOpen} />
  </SectionCard>;
}
