import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { NoData } from "@/components/ui/no-data";

export type PerformanceView = { pressure: string; services: { service_id: string; ready: number; target: number; queued: number; running: number; reason: string }[]; history: { at_ms: number; reason: string }[] };

export function PerformanceHistory({ history }: { history: PerformanceView["history"] }) {
  const { t, i18n } = useTranslation("cluster");
  return <details className="text-sm"><summary className="cursor-pointer font-medium">{t("performance.history")} ({history.length})</summary><div className="mt-2 max-h-64 overflow-auto">{history.length ? <ul className="divide-y divide-line">{history.map((event, index) => <li key={`${event.at_ms}:${index}`} className="space-y-1 py-2"><p className="break-words">{event.reason}</p><time className="text-xs text-muted" dateTime={new Date(event.at_ms).toISOString()}>{new Date(event.at_ms).toLocaleString(i18n.language)}</time></li>)}</ul> : <NoData />}</div></details>;
}

export function PerformanceData({ data, onInspect }: { data: PerformanceView; onInspect?: (id: string) => void }) {
  const { t } = useTranslation("cluster");
  return <div className="space-y-4">
    {onInspect ? <div className="flex flex-wrap items-center gap-2 text-sm"><span>{t("performance.pressure")}</span><Badge>{data.pressure}</Badge></div> : null}
    <div className="max-h-96 space-y-3 overflow-auto">{data.services.length ? data.services.map((app) => <div key={app.service_id} className="space-y-2 border-b border-line py-2 text-sm">
      {onInspect ? <p className="break-all font-medium">{app.service_id}</p> : null}
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3"><div><dt className="text-muted">{t("performance.readiness")}</dt><dd className="tabular-nums">{app.ready} / {app.target}</dd></div><div><dt className="text-muted">{t("performance.queued")}</dt><dd className="tabular-nums">{app.queued}</dd></div><div><dt className="text-muted">{t("performance.running")}</dt><dd className="tabular-nums">{app.running}</dd></div></dl>
      <p className="break-words text-muted">{app.reason}</p>{onInspect ? <Button size="sm" variant="secondary" onClick={() => onInspect(app.service_id)}>{t("performance.inspect")}</Button> : null}
    </div>) : <NoData />}</div>
    <PerformanceHistory history={data.history} />
  </div>;
}
