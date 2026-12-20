import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { PerformanceData, type PerformanceView } from "@/components/features/analytics/performance-data";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { MigrationProgress } from "./migrate-dialog";
import { useMigrations } from "./use-migrations";

function MigrationDrilldown({ id }: { id: string }) {
  const { t } = useTranslation("cluster");
  const history = useMigrations(id);
  return <div className="space-y-4"><h3 className="text-sm font-medium">{t("migration.history")}</h3>{history.isPending ? <Skeleton className="h-24 w-full" /> : history.isError ? <div role="alert" className="space-y-2 text-sm"><p>{errorMessage(history.error)}</p><Button variant="secondary" onClick={() => void history.refetch()}>{t("migration.retry")}</Button></div> : history.data.items.length ? <ul className="max-h-80 divide-y divide-line overflow-auto">{history.data.items.map((migration) => <li key={migration.id} className="space-y-2 py-3 text-sm"><div className="flex flex-wrap justify-between gap-2"><span className="break-all">{migration.from} → {migration.to}</span><Badge>{t(`migration.phases.${migration.state}`, { defaultValue: migration.state })}</Badge></div><MigrationProgress migration={migration} /></li>)}</ul> : <p className="text-sm text-muted">{t("migration.empty")}</p>}</div>;
}

export function ClusterPerformance() {
  const { t } = useTranslation("cluster");
  const [selected, setSelected] = useState<string | null>(null);
  const query = useQuery({ queryKey: ["admin", "cluster", "performance"], queryFn: () => api.get<PerformanceView>("/admin/cluster/performance"), refetchInterval: 10_000 });
  return <><SectionCard title={t("performance.title")} description={t("performance.description")}>
    {query.isPending ? <Skeleton className="h-32 w-full" /> : query.isError ? <div role="alert" className="space-y-2 text-sm"><p>{errorMessage(query.error)}</p><Button variant="secondary" onClick={() => void query.refetch()}>{t("migration.retry")}</Button></div> : <PerformanceData data={query.data} onInspect={setSelected} />}
  </SectionCard><Dialog open={selected !== null} onOpenChange={(open) => { if (!open) setSelected(null); }}><DialogContent className="max-h-[85vh] overflow-auto"><DialogHeader><DialogTitle>{t("performance.inspect")}</DialogTitle><DialogDescription className="break-all">{selected}</DialogDescription></DialogHeader>{selected ? <MigrationDrilldown key={selected} id={selected} /> : null}</DialogContent></Dialog></>;
}
