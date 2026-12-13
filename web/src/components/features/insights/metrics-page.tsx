import { useState } from "react";
import { useTranslation } from "react-i18next";

import { QueryError } from "@/components/features/empty/query-error";
import { EmptyState } from "@/components/ui/empty-state";
import { Segmented } from "@/components/ui/segmented";
import { Skeleton } from "@/components/ui/skeleton";
import { Sparkline, StatTile } from "@/components/ui/stat-tile";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";

import { useMetrics, type MetricsWindow } from "./hooks";

const fmt = (n: number, d = 1) => n.toLocaleString(undefined, { maximumFractionDigits: d });

// MetricsPage: live request rate, latency and errors per service, refreshed every 15 s. Per-service memory is not
// exposed by the runtime; the Running/Queued/Limit columns show admission pressure instead.
export function MetricsPage({ org }: { org: string }) {
  const { t } = useTranslation("insights");
  const [win, setWin] = useState<MetricsWindow>("1h");
  const q = useMetrics(org, win);
  const rows = q.data?.services ?? [];
  const ok = rows.filter((r) => !r.failed);
  const requests = ok.reduce((a, r) => a + r.requests, 0);
  const errors = ok.reduce((a, r) => a + r.errors, 0);
  const rps = ok.reduce((a, r) => a + r.rps, 0);
  const p95 = ok.reduce((a, r) => Math.max(a, r.p95_ms), 0);

  return (
    <div className="flex flex-col gap-4">
      <Segmented
        label={t("metrics.window")}
        value={win}
        onChange={setWin}
        options={[{ value: "5m", label: t("metrics.w5m") }, { value: "1h", label: t("metrics.w1h") }, { value: "24h", label: t("metrics.w24h") }]}
      />
      {q.isPending ? <Skeleton className="h-64 w-full" /> : q.isError ? <QueryError notFoundTitle={t("loadFailed")} error={q.error} onRetry={() => void q.refetch()} /> : rows.length === 0 ? (
        <EmptyState title={t("metrics.empty")} description={t("metrics.emptyHint")} />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label={t("metrics.rps")} value={fmt(rps, 2)} />
            <StatTile label={t("metrics.requests")} value={fmt(requests, 0)} />
            <StatTile label={t("metrics.errors")} value={requests ? `${fmt((errors / requests) * 100, 2)}%` : "0%"} tone={errors > 0 ? "warning" : "neutral"} hint={t("metrics.errorCount", { count: errors })} />
            <StatTile label={t("metrics.p95")} value={`${fmt(p95, 0)} ms`} />
          </dl>
          <div className="overflow-x-auto rounded-lg border border-line bg-surface">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("col.service")}</TableHead>
                  <TableHead className="text-right">{t("metrics.rps")}</TableHead>
                  <TableHead className="hidden w-32 md:table-cell">{t("metrics.trend")}</TableHead>
                  <TableHead className="text-right">{t("metrics.p50")}</TableHead>
                  <TableHead className="text-right">{t("metrics.p95")}</TableHead>
                  <TableHead className="text-right">{t("metrics.errors")}</TableHead>
                  <TableHead className="text-right">{t("metrics.running")}</TableHead>
                  <TableHead className="text-right">{t("metrics.sockets")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={`${r.project}/${r.slug}`}>
                    <TableCell>
                      <div className="font-medium">{r.name ?? r.slug}</div>
                      <div className="text-xs text-muted">{r.project} · {r.environment}</div>
                    </TableCell>
                    {r.failed ? (
                      <TableCell colSpan={7}><Badge variant="danger">{t("metrics.unavailable")}</Badge></TableCell>
                    ) : (
                      <>
                        <TableCell className="text-right tabular-nums">{fmt(r.rps, 2)}</TableCell>
                        <TableCell className="hidden md:table-cell"><Sparkline values={r.series.map((p) => p.count)} /></TableCell>
                        <TableCell className="text-right tabular-nums">{fmt(r.p50_ms, 0)} ms</TableCell>
                        <TableCell className="text-right tabular-nums">{fmt(r.p95_ms, 0)} ms</TableCell>
                        <TableCell className="text-right tabular-nums">{r.errors > 0 ? <Badge variant="danger">{fmt(r.error_rate * 100, 2)}%</Badge> : "0%"}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.running ?? "–"}{r.limit != null ? ` / ${r.limit}` : ""}{r.queued ? ` (+${r.queued})` : ""}</TableCell>
                        <TableCell className="text-right tabular-nums">{r.sockets ?? "–"}</TableCell>
                      </>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {q.data?.truncated ? <p className="text-xs text-muted">{t("metrics.truncated")}</p> : null}
        </>
      )}
    </div>
  );
}
