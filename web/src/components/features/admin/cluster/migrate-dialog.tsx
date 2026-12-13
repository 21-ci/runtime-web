import { useQueryClient } from "@tanstack/react-query";
import { Check, Loader2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { errorMessage } from "@/lib/error-message";
import { formatBytes, formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CLUSTER_KEY, useClusterAction, type NodeView } from "./use-cluster";
import { migrationApi, PHASES, TERMINAL, useMigration, type MigrationView, type ServicePlacement, type DryRun } from "./use-migrations";

export function MigrationProgress({ migration }: { migration: MigrationView }) {
  const { t } = useTranslation("cluster");
  const current = PHASES.indexOf(migration.state);
  return <div className="space-y-3" aria-live="polite">
    <ol className="grid grid-cols-3 gap-2 text-xs">
      {PHASES.map((phase, i) => <li key={phase} aria-current={phase === migration.state ? "step" : undefined} className={cn("flex items-center gap-2 rounded-md p-2", i === current ? "bg-accent-soft text-accent" : "text-muted")}>
        <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-current">{i < current ? <Check className="size-3" aria-hidden /> : i === current && !TERMINAL[migration.state] ? <Loader2 className="size-3 animate-spin motion-reduce:animate-none" aria-hidden /> : i + 1}</span>
        <span className="break-words">{t(`migration.phases.${phase}`, { defaultValue: phase })}</span>
      </li>)}
    </ol>
    {migration.progress ? <><Progress aria-label={t("migration.progress")} value={migration.progress.bytes_total > 0 ? Math.min(100, migration.progress.bytes_copied / migration.progress.bytes_total * 100) : 0} /><p className="text-xs text-muted">{formatBytes(migration.progress.bytes_copied)} / {formatBytes(migration.progress.bytes_total)} · {formatDuration(migration.progress.lag_ms)}</p></> : null}
    <p className="text-sm">{t(`migration.phases.${migration.state}`, { defaultValue: migration.state })}</p>
    {migration.pause_ms != null ? <p className="rounded-md bg-tag-green-bg p-3 text-tag-green-text">{t("migration.pause", { ms: migration.pause_ms })}</p> : null}
    {TERMINAL[migration.state] && migration.updated_at != null ? <p className="text-xs text-muted">{t("migration.elapsed", { duration: formatDuration(new Date(migration.updated_at).getTime() - new Date(migration.started_at).getTime()) })}</p> : null}
    {migration.error ? <p role="alert" className="text-danger-text">{migration.error}</p> : null}
  </div>;
}

export function MigrateDialog({ placement, nodes, open, onOpenChange }: { placement: ServicePlacement; nodes: NodeView[]; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation("cluster");
  const queryClient = useQueryClient();
  const [to, setTo] = useState("");
  const [checks, setChecks] = useState<DryRun | null>(null);
  const [started, setStarted] = useState<MigrationView | null>(null);
  const live = useMigration(placement.service, started?.id);
  const migration = started && TERMINAL[started.state] ? started : live.data ?? started;
  const request = useClusterAction((dry: boolean) => migrationApi.start(placement.service, to, dry), { onSuccess: (result) => { if ("checks" in result) setChecks(result); else setStarted(result); } });
  const abort = useClusterAction(() => migrationApi.action(placement.service, migration!.id, "abort"), { onSuccess: (result) => {
    setStarted(result);
    queryClient.setQueryData([...CLUSTER_KEY, "migration", placement.service, result.id], result);
  } });
  const candidates = nodes.filter((n) => n.role !== "witness" && n.id !== placement.primary && n.state === "up");
  const canAbort = migration && !TERMINAL[migration.state] && !["Flipping", "Flipped", "Aborting"].includes(migration.state);
  return <Dialog open={open} onOpenChange={onOpenChange}><DialogContent className="max-h-[90dvh] overflow-y-auto">
    <DialogHeader><DialogTitle>{t("migration.title", { app: placement.service })}</DialogTitle><DialogDescription>{t("migration.description")}</DialogDescription></DialogHeader>
    {migration ? <MigrationProgress migration={migration} /> : <div className="space-y-4">
      <div className="space-y-2"><Label htmlFor="migration-target">{t("migration.target")}</Label><Select value={to} onValueChange={(v) => { setTo(v); setChecks(null); }} disabled={request.isPending}><SelectTrigger id="migration-target"><SelectValue placeholder={t("migration.choose")} /></SelectTrigger><SelectContent>{candidates.map((n) => { const standby = placement.standbys.find((s) => s.node === n.id); return <SelectItem key={n.id} value={n.id}>{n.name} · {t(`placement.${standby?.state ?? "cold"}`)}{standby?.lag_ms != null ? ` · ${standby.lag_ms} ms` : ""}</SelectItem>; })}</SelectContent></Select></div>
      {!candidates.length ? <p className="text-sm text-muted">{t("migration.noTargets")}</p> : null}
      {checks ? <ul className="space-y-2" aria-live="polite">{checks.checks.map((c) => <li key={c.name} className={cn("rounded-md p-3 text-sm", c.ok ? "bg-tag-green-bg text-tag-green-text" : "bg-danger-soft text-danger-text")}><span className="font-medium">{c.ok ? "✓" : "×"} {c.name}</span><p>{c.detail}</p></li>)}</ul> : null}
    </div>}
    {request.error || abort.error || live.error ? <p role="alert" className="text-sm text-danger-text">{errorMessage(request.error ?? abort.error ?? live.error)}</p> : null}
    <DialogFooter><Button variant="secondary" onClick={() => onOpenChange(false)}>{t("migration.close")}</Button>{canAbort ? <Button variant="danger" disabled={abort.isPending} onClick={() => abort.mutate(undefined)}>{t("migration.abort")}</Button> : null}{!migration ? <><Button variant="secondary" disabled={!to || request.isPending} onClick={() => request.mutate(true)}>{t("migration.check")}</Button><Button variant="default" disabled={placement.pinned || request.isPending || !checks?.checks.length || !checks.checks.every((c) => c.ok)} onClick={() => request.mutate(false)}>{request.isPending ? <Loader2 className="size-4 animate-spin motion-reduce:animate-none" aria-hidden /> : null}{t("migration.start")}</Button></> : null}</DialogFooter>
  </DialogContent></Dialog>;
}
