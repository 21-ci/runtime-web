import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { useMigrations, TERMINAL, type ServicePlacement } from "./use-migrations";

export function PlacementBadges({ node, placements }: { node: string; placements: ServicePlacement[] }) {
  const { t } = useTranslation("cluster");
  return <ul className="space-y-2 border-t border-line pt-2">{placements.filter((p) => p.primary === node || p.standbys.some((s) => s.node === node)).map((p) => {
    const standby = p.standbys.find((s) => s.node === node);
    return <li key={p.service} className="space-y-1"><span className="block break-all text-xs font-medium">{p.service}</span><Badge variant={p.primary === node ? "success" : standby?.state === "warm" ? "blue" : "default"}>{t(p.primary === node ? "placement.running" : `placement.${standby?.state ?? "cold"}`)}</Badge>{standby?.lag_ms != null ? <span className="ml-1 text-xs text-muted">{standby.lag_ms} ms</span> : null}<MigratingBadge service={p.service} node={node} /></li>;
  })}</ul>;
}
function MigratingBadge({ service, node }: { service: string; node: string }) {
  const { t } = useTranslation("cluster");
  const migrations = useMigrations(service);
  const active = migrations.data?.items.find((m) => !TERMINAL[m.state] && (m.from === node || m.to === node));
  if (!active) return null;
  return <div className="space-y-1"><Badge variant="purple">{t("placement.migrating")} · {t(`migration.phases.${active.state}`, { defaultValue: active.state })}</Badge><Progress aria-label={t("migration.progress")} value={active.progress?.bytes_total ? active.progress.bytes_copied / active.progress.bytes_total * 100 : 0} /></div>;
}
