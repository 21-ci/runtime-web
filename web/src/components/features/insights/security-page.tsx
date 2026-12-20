import { RefreshCw, ShieldAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

import { QueryError } from "@/components/features/empty/query-error";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { StatTile } from "@/components/ui/stat-tile";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDateTime } from "@/lib/format";

import { useRescan, useSecurity, type Severity } from "./hooks";

const ORDER: Severity[] = ["critical", "high", "medium", "low"];
const TONE = { critical: "danger", high: "danger", medium: "warning", low: "default" } as const;

// SecurityPage: dependency scan status for every service the user can read, with a rescan per row or for all.
export function SecurityPage({ org, canScan }: { org: string; canScan: boolean }) {
  const { t } = useTranslation("insights");
  const q = useSecurity(org);
  const rescan = useRescan(org);
  const run = (apps: string[]) =>
    rescan.mutate(apps, {
      onSuccess: (r) => (r.failed.length ? toast.error(t("security.rescanPartial", { count: r.failed.length })) : toast.success(t("security.rescanned"))),
      onError: () => toast.error(t("security.rescanFailed")),
    });

  if (q.isPending) return <Skeleton className="h-64 w-full" />;
  if (q.isError) return <QueryError notFoundTitle={t("loadFailed")} error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  if (d.services.length === 0) return <EmptyState icon={ShieldAlert} title={t("security.empty")} description={t("security.emptyHint")} />;
  const first10 = d.services.slice(0, 10).map((s) => s.slug);

  return (
    <div className="flex flex-col gap-4">
      {!d.scan_enabled ? <p role="status" className="rounded-lg border border-line bg-surface p-3 text-sm text-muted">{t("security.disabled")}</p> : null}
      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {ORDER.map((s) => <StatTile key={s} label={t(`sev.${s}`)} value={d.totals[s]} tone={d.totals[s] > 0 && s !== "low" ? "danger" : "neutral"} />)}
      </dl>
      {canScan ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={rescan.isPending} onClick={() => run(first10)}>
            <RefreshCw className={rescan.isPending ? "animate-spin" : undefined} />
            {t("security.rescanAll")}
          </Button>
          {d.services.length > 10 ? <span className="text-xs text-muted">{t("security.rescanLimit")}</span> : null}
        </div>
      ) : null}
      <div className="overflow-x-auto rounded-lg border border-line bg-surface">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("col.service")}</TableHead>
              <TableHead>{t("security.findings")}</TableHead>
              <TableHead className="hidden sm:table-cell">{t("security.scanned")}</TableHead>
              <TableHead>{t("security.lock")}</TableHead>
              {canScan ? <TableHead className="w-24"><span className="sr-only">{t("security.rescan")}</span></TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {d.services.map((r) => {
              const total = ORDER.reduce((a, s) => a + r.counts[s], 0);
              return (
                <TableRow key={`${r.project}/${r.slug}`}>
                  <TableCell>
                    <div className="font-medium">{r.name ?? r.slug}</div>
                    <div className="text-xs text-muted">{r.project} · {r.environment} · {t("security.deps", { count: r.dependencies })}</div>
                  </TableCell>
                  <TableCell>
                    {r.scanned_at === null ? <Badge>{t("security.notScanned")}</Badge> : total === 0 ? <Badge variant="success">{t("security.clean")}</Badge> : (
                      <span className="flex flex-wrap gap-1">{ORDER.filter((s) => r.counts[s] > 0).map((s) => <Badge key={s} variant={TONE[s]}>{r.counts[s]} {t(`sev.${s}`)}</Badge>)}</span>
                    )}
                    {r.acknowledged > 0 ? <span className="ml-1 text-xs text-muted">{t("security.acked", { count: r.acknowledged })}</span> : null}
                  </TableCell>
                  <TableCell className="hidden text-muted sm:table-cell">{r.scanned_at ? formatDateTime(r.scanned_at) : "–"}</TableCell>
                  <TableCell>{r.blocked ? <Badge variant="danger">{t("security.blocked")}</Badge> : r.lock_enabled ? <Badge variant="info">{t("security.lockOn")}</Badge> : <span className="text-muted">–</span>}</TableCell>
                  {canScan ? (
                    <TableCell className="text-right">
                      <Button size="sm" disabled={rescan.isPending} onClick={() => run([r.slug])}>{t("security.rescan")}</Button>
                    </TableCell>
                  ) : null}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
