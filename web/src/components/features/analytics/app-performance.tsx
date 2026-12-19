import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { appPath } from "@/components/features/app-header/hooks";
import { Button } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/section-card";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { PerformanceData, type PerformanceView } from "./performance-data";

export function AppPerformance({ org, app }: { org: string; app: string }) {
  const { t } = useTranslation("cluster");
  const query = useQuery({ queryKey: ["app-performance", org, app], queryFn: () => api.get<PerformanceView>(`${appPath(org, app)}/performance`), refetchInterval: 10_000 });
  return <SectionCard title={t("performance.title")} description={t("performance.appDescription")}>
    {query.isError ? <div role="alert" className="space-y-2 text-sm"><p>{errorMessage(query.error)}</p><Button variant="secondary" onClick={() => void query.refetch()}>{t("migration.retry")}</Button></div> : query.isPending ? <Skeleton className="h-32 w-full" /> : <PerformanceData data={query.data} />}
  </SectionCard>;
}
