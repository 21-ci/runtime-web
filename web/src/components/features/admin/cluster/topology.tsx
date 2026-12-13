import { Crown } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Badge } from "@/components/ui/badge";
import { SectionCard } from "@/components/ui/section-card";
import { cn } from "@/lib/utils";

import type { NodeView } from "./use-cluster";
import { usePlacements, type ServicePlacement } from "./use-migrations";
import { PlacementBadges } from "./placement-badges";

const LAG_WARN_SECS = 5;

function pct(v: number | null) {
  return v === null ? "–" : `${Math.round(v)}%`;
}

// Topology lays the nodes out as cards, the leader first, each with its role, health and replication lag.
export function Topology({ nodes, placements: suppliedPlacements }: { nodes: NodeView[]; placements?: ServicePlacement[] }) {
  const { t } = useTranslation("cluster");
  const placementQuery = usePlacements(suppliedPlacements === undefined);
  const placements = suppliedPlacements ?? placementQuery.data?.items ?? [];
  const sorted = [...nodes].sort((a, b) => Number(b.is_leader) - Number(a.is_leader) || a.name.localeCompare(b.name));
  return (
    <SectionCard title={t("topology.title")} description={t("topology.description")}>
      <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {sorted.map((n) => {
          const healthy = n.state === "healthy" || n.state === "up" || n.state === "online";
          const lagging = n.repl_lag_secs !== null && n.repl_lag_secs > LAG_WARN_SECS;
          return (
            <li key={n.id} className={cn("flex min-w-0 flex-col gap-2 rounded-lg border bg-surface p-3", n.is_leader ? "border-accent" : "border-line")}>
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5 font-medium">
                  {n.is_leader ? <Crown className="size-4 shrink-0 text-accent" aria-label={t("topology.leader")} /> : null}
                  <span className="truncate">{n.name || n.advertise_addr}</span>
                </span>
                <Badge variant={n.role === "voter" ? "accent" : "outline"}>{n.role}</Badge>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Badge dot variant={healthy ? "success" : "warning"}>{n.state}</Badge>
                {n.is_leader ? null : (
                  <Badge variant={n.repl_lag_secs === null ? "outline" : lagging ? "warning" : "success"}>
                    {n.repl_lag_secs === null ? t("topology.noReplication") : t("topology.lag", { secs: n.repl_lag_secs.toFixed(1) })}
                  </Badge>
                )}
              </div>
              <dl className="grid grid-cols-3 gap-2 text-xs">
                <div><dt className="text-muted">{t("topology.rtt")}</dt><dd>{n.rtt_ms == null ? "–" : `${n.rtt_ms.toFixed(1)} ms`}</dd></div>
                <div><dt className="text-muted">{t("topology.cpu")}</dt><dd>{pct(n.cpu_pct)}</dd></div>
                <div><dt className="text-muted">{t("topology.mem")}</dt><dd>{pct(n.mem_pct)}</dd></div>
              </dl>
              {placements.length ? <PlacementBadges node={n.id} placements={placements} /> : null}
            </li>
          );
        })}
      </ul>
    </SectionCard>
  );
}
