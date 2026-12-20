import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { SectionCard } from "@/components/ui/section-card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError } from "@/lib/api";
import { errorMessage } from "@/lib/error-message";
import { PerformanceHistory } from "@/components/features/analytics/performance-data";
import { useEnableIngress, useIngress } from "./use-ingress";

export function IngressPanel() {
  const { t } = useTranslation("cluster");
  const query = useIngress();
  const enable = useEnableIngress();
  const [open, setOpen] = useState(false);
  const [node, setNode] = useState("");
  const available = query.data?.instances.filter((instance) => !instance.enabled) ?? [];
  const validNode = available.some((instance) => instance.node_id === node);
  const stale = enable.error instanceof ApiError && enable.error.status === 409;
  const denied = enable.error instanceof ApiError && [403, 503].includes(enable.error.status);
  function close(value: boolean) {
    if (enable.isPending) return;
    setOpen(value);
    if (!value) { setNode(""); enable.reset(); }
  }
  return <SectionCard title={t("ingress.title")} description={t("ingress.description")} actions={query.data && !query.isError ? <Button size="sm" variant="secondary" disabled={!available.length} onClick={() => setOpen(true)}>{t("ingress.add")}</Button> : null}>
    {query.isPending ? <Skeleton className="h-28 w-full" /> : query.isError ? <div role="alert" className="space-y-2 text-sm"><p>{query.error instanceof ApiError && query.error.status === 503 ? t("ingress.disabled") : errorMessage(query.error)}</p><Button variant="secondary" onClick={() => void query.refetch()}>{t("migration.retry")}</Button></div> : <div className="space-y-4">
      <p className="text-sm tabular-nums">{t("ingress.generation", { count: query.data.generation })}</p>
      <div className="max-h-80 space-y-2 overflow-auto">
        {query.data.instances.map((instance) => <div key={instance.node_id} className="flex flex-wrap items-center justify-between gap-2 border-b border-line py-2 text-sm"><span className="min-w-0 break-all">{instance.node_id}<span className="block text-xs text-muted">{instance.address}</span></span><Badge variant={instance.enabled ? "success" : "default"}>{t(instance.enabled ? "ingress.enabled" : "ingress.off")}</Badge></div>)}
        {!query.data.instances.length ? <p className="text-sm text-muted">{t("ingress.empty")}</p> : null}
      </div>
      <h3 className="text-sm font-medium">{t("ingress.targets")}</h3>
      <div className="max-h-80 space-y-2 overflow-auto">{query.data.targets.map((target) => <div key={target.name} className="space-y-1 border-b border-line py-2 text-sm"><div className="flex flex-wrap items-center justify-between gap-2"><span className="break-all">{target.name}</span><Badge variant={target.error ? "danger" : target.applied_generation === query.data.generation ? "success" : "default"}>{target.phase}</Badge></div><p className="text-xs text-muted">{t("ingress.applied", { count: target.applied_generation })}</p>{target.error ? <p className="break-words text-danger-text">{target.error}</p> : null}</div>)}{!query.data.targets.length ? <p className="text-sm text-muted">{t("ingress.noTargets")}</p> : null}</div>
      <PerformanceHistory history={query.data.history} />
    </div>}
    <Dialog open={open} onOpenChange={close}><DialogContent><DialogHeader><DialogTitle>{t("ingress.add")}</DialogTitle><DialogDescription>{t("ingress.allowlist")}</DialogDescription></DialogHeader><div className="space-y-3"><Label htmlFor="ingress-node">{t("ingress.node")}</Label><Select value={validNode ? node : ""} onValueChange={setNode} disabled={enable.isPending || query.isFetching}><SelectTrigger id="ingress-node"><SelectValue placeholder={t("ingress.choose")} /></SelectTrigger><SelectContent>{available.map((instance) => <SelectItem key={instance.node_id} value={instance.node_id}>{instance.node_id} · {instance.address}</SelectItem>)}</SelectContent></Select>
      {enable.error ? <p role="alert" className="text-sm text-danger-text">{stale ? t("ingress.stale") : errorMessage(enable.error)}</p> : null}
      <Button disabled={!validNode || enable.isPending || query.isFetching || query.isError || denied} onClick={() => { if (!query.data || !validNode) return; enable.mutate({ node_id: node, enabled: true, generation: query.data.generation }, { onSuccess: () => { setOpen(false); setNode(""); enable.reset(); } }); }}>{enable.isPending ? <Loader2 aria-hidden className="size-4 animate-spin motion-reduce:animate-none" /> : null}{enable.isPending ? t("ingress.saving") : t("ingress.enable")}</Button>
    </div></DialogContent></Dialog>
  </SectionCard>;
}
